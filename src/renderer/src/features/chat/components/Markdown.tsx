import { isValidElement, memo, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { useT } from "../../../i18n";
import { DisclosureIcon, ZoomableImage } from "../../../shared/ui";
import { countDiffChanges } from "../../../shared/lib/diff";
import { highlightCode } from "../../../shared/lib/highlight";
import { splitStreamedSegments } from "../lib/stream-markdown";
import { cacheSettledMarkdown } from "../lib/markdown-cache";
import { remarkHtmlImages } from "../lib/markdown-html-images";
import { remarkHtmlAudio } from "../lib/markdown-html-audio";
import { markdownUrlTransform } from "../lib/markdown-image";
import { isAudioMarkdownTarget } from "../lib/markdown-audio";
import { useHistoryContent } from "../lib/use-history-content";
import { InsideMarkdownLinkContext, MarkdownImage } from "./MarkdownImage";
import { MarkdownAudio } from "./MarkdownAudio";
import { diffPatchFromDetails, previewToolOutput } from "../lib/tool-preview";
import { useUiStore } from "../../../app/settings-store";
import { DiffView } from "../../viewer";
import type { ImageContent } from "@shared/protocol/types";

interface MarkdownProps {
	text: string;
}

const LIVE_PLUGINS = [remarkGfm, remarkHtmlAudio, remarkHtmlImages];
const REMARK_PLUGINS = [remarkGfm, remarkHtmlAudio, remarkHtmlImages, cacheSettledMarkdown];

/**
 * Renders a code block with the languages registered in lib/highlight.ts.
 *
 * The highlighted output is escaped HTML produced by `hljs.highlight`, so
 * assigning it as HTML cannot inject markup from the model.
 */
function HighlightedCode({
	className,
	children,
	cache,
}: {
	className?: string;
	children?: React.ReactNode;
	cache: boolean;
}) {
	const source = String(children ?? "").replace(/\n$/, "");
	const language = /language-([\w-]+)/.exec(className ?? "")?.[1];
	const highlighted = useMemo(
		() => (language ? highlightCode(source, language, cache ? undefined : { cache: false }) : undefined),
		[cache, language, source],
	);
	if (highlighted === undefined) return <code className={className}>{children}</code>;
	// `hljs` is the hook the palette-driven syntax rules in styles.css target.
	return (
		<code className={`hljs${className ? ` ${className}` : ""}`} dangerouslySetInnerHTML={{ __html: highlighted }} />
	);
}

function CodeBlock({ className, children }: { className?: string; children?: React.ReactNode }) {
	return (
		<HighlightedCode className={className} cache>
			{children}
		</HighlightedCode>
	);
}

/** Live code fences skip the global highlight cache so partial streamed prefixes
 * cannot evict settled code blocks from the 64-entry LRU. */
function LiveCodeBlock({ className, children }: { className?: string; children?: React.ReactNode }) {
	return (
		<HighlightedCode className={className} cache={false}>
			{children}
		</HighlightedCode>
	);
}

/** Only http(s) and mailto links from model markdown may invoke the OS opener. */
export function isExternalHref(href: string | undefined): href is string {
	return typeof href === "string" && /^(?:https?:\/\/|mailto:)/i.test(href.trim());
}

/** Text label of a link whose target is an audio file. */
function linkLabel(children: React.ReactNode): string | undefined {
	if (typeof children === "string" || typeof children === "number") return String(children).trim() || undefined;
	if (Array.isArray(children)) {
		const parts = children.map((child) => linkLabel(child)).filter(Boolean);
		return parts.length > 0 ? parts.join(" ") : undefined;
	}
	if (isValidElement<{ children?: React.ReactNode }>(children)) return linkLabel(children.props.children);
	return undefined;
}

const SHARED_MARKDOWN_ELEMENTS = {
	a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
		// Audio links (`[语音](clip.wav)`) become inline players instead of a
		// navigation target the WebView cannot load from `tauri://localhost`.
		if (isAudioMarkdownTarget(href)) {
			const trimmedHref = href?.trim();
			const isDataUrl = Boolean(trimmedHref && /^data:/i.test(trimmedHref));
			const label = linkLabel(children);
			// Autolinked bare URLs use the URL as their text; don't print it twice.
			// Never leak inline `data:` URLs into titles.
			return (
				<MarkdownAudio
					src={href}
					label={label === trimmedHref ? undefined : label}
					title={isDataUrl ? undefined : trimmedHref}
				/>
			);
		}
		const external = isExternalHref(href) ? href.trim() : undefined;
		return (
			<a
				href={external}
				onClick={(event) => {
					event.preventDefault();
					if (external) void window.pi.openPath(external);
				}}
			>
				<InsideMarkdownLinkContext.Provider value={true}>{children}</InsideMarkdownLinkContext.Provider>
			</a>
		);
	},
	// Remote URLs render directly (CSP allows http/https for images with no-referrer),
	// and workspace-local paths load through the native `pi:files-preview` IPC.
	img: ({
		src,
		alt,
		title,
		width,
		height,
	}: {
		src?: string;
		alt?: string;
		title?: string;
		width?: string | number;
		height?: string | number;
	}) =>
		isAudioMarkdownTarget(src) ? (
			<MarkdownAudio src={src} label={alt} title={title} />
		) : (
			<MarkdownImage src={src} alt={alt} title={title} width={width} height={height} />
		),
	audio: ({ src, title }: { src?: string; title?: string }) => <MarkdownAudio src={src} label={title} title={title} />,
};

const MARKDOWN_COMPONENTS = { ...SHARED_MARKDOWN_ELEMENTS, code: CodeBlock };
const LIVE_MARKDOWN_COMPONENTS = { ...SHARED_MARKDOWN_ELEMENTS, code: LiveCodeBlock };

/**
 * The parsing part of `Markdown` without its wrapper element, so a streamed
 * message can render its settled prefix and its live tail as two bodies inside
 * one `.markdown` block.
 */
const MarkdownBody = memo(function MarkdownBody({ text, live }: MarkdownProps & { live?: boolean }) {
	return (
		<ReactMarkdown
			remarkPlugins={live ? LIVE_PLUGINS : REMARK_PLUGINS}
			components={live ? LIVE_MARKDOWN_COMPONENTS : MARKDOWN_COMPONENTS}
			urlTransform={markdownUrlTransform}
		>
			{text}
		</ReactMarkdown>
	);
});

/**
 * Renders assistant markdown with syntax highlighting and safe defaults.
 *
 * Memoized on the text: parsing markdown and running highlight.js is the most
 * expensive thing the transcript does, and settled messages never change.
 */
export const Markdown = memo(function Markdown({ text }: MarkdownProps) {
	return (
		<div className="markdown">
			<MarkdownBody text={text} />
		</div>
	);
});

/** Skip even the segment walk between throttled updates. Stable parts retain
 * their own memoized markdown while the growing tail is parsed again; both stay
 * out of the global settled-message LRU so partial chunks never evict history. */
export const StreamingMarkdown = memo(function StreamingMarkdown({ text }: MarkdownProps) {
	const segments = splitStreamedSegments(text);
	return (
		<div className="markdown">
			{segments.parts.map((part, index) => (
				<MarkdownBody key={index} text={part} live />
			))}
			{segments.tail ? <MarkdownBody text={segments.tail} live /> : null}
		</div>
	);
});

interface ToolChipProps {
	displayKey?: string;
	name: string;
	args: Record<string, unknown>;
	status: "running" | "success" | "error";
	output: string;
	/** Image blocks returned by the tool, shown even while the chip is collapsed. */
	images?: ImageContent[];
	/** Structured result (`details` on pi's tool result); `edit` carries its patch here. */
	details?: unknown;
	durationMs?: number;
	/** True for the newest call in the transcript; it opens with its details. */
	latest?: boolean;
}

const ARG_PREVIEW_KEYS = ["command", "pattern", "query", "path", "file_path", "url", "name", "description"];
/** How much of the heading argument fits one line before it is cut for the summary. */
const SUMMARY_MAX_CHARS = 160;

/** Built-in tools whose arguments already are the headline, so the body never repeats them. */
const HEADLINE_ARG_TOOLS = new Set([
	"bash",
	"powershell",
	"shell",
	"edit",
	"read",
	"write",
	"grep",
	"find",
	"ls",
	"glob",
	"tool_search",
]);

/** Collapses whitespace so the heading can never wrap or grow past one line. */
function oneLine(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

/**
 * The argument that best names the call, with its key.
 *
 * The key matters to the expanded body: only a command is repeated as plain
 * text when the heading had to cut it, while a path or pattern stays folded
 * into the result preview it already labels.
 */
function headlineArgument(args: Record<string, unknown>): { key: string; value: string } | undefined {
	for (const key of ARG_PREVIEW_KEYS) {
		const value = args[key];
		if (typeof value === "string" && value.trim()) return { key, value };
	}
	const firstString = Object.values(args).find((value) => typeof value === "string");
	return typeof firstString === "string" ? { key: "", value: firstString } : undefined;
}

function prettyArgs(args: Record<string, unknown>): string {
	try {
		return JSON.stringify(args, null, 2);
	} catch {
		return String(args);
	}
}

/** Only mounted when a chip actually renders a diff, so non-diff chips do not subscribe to `diffMode`. */
function ToolDiff({ name, patch }: { name: string; patch: string }) {
	const diffMode = useUiStore((state) => state.diffMode);
	const diff = useMemo(() => ({ path: name, diff: patch, truncated: false }), [name, patch]);
	return (
		<div className="tool-diff">
			<DiffView diff={diff} mode={diffMode} showStats={false} />
		</div>
	);
}

export const ToolChip = memo(function ToolChip({
	name,
	args,
	status,
	displayKey,
	output: inlineOutput,
	images: inlineImages,
	details,
	durationMs,
	latest = false,
}: ToolChipProps) {
	const t = useT();
	// Details stay behind the summary until asked for: even the newest call shows
	// a bounded preview, so no chip is taller than a few lines of output.
	const [open, setOpen] = useState(false);
	const deferred = useHistoryContent(open || latest ? displayKey : undefined);
	const output = deferred?.output ?? inlineOutput;
	const images = deferred?.images ?? inlineImages;
	// A tool result is often just an image (`read`). It stands in for the preview:
	// shown for the active call and while the chip is open, folded in the history
	// like every other result. Clicking one opens the full-screen lightbox.
	const headline = useMemo(() => headlineArgument(args), [args]);
	const summary = useMemo(() => {
		if (!headline) return "";
		const line = oneLine(headline.value);
		return line.length > SUMMARY_MAX_CHARS ? `${line.slice(0, SUMMARY_MAX_CHARS)}…` : line;
	}, [headline]);
	// write reports success as a sentence, but its readable content is the file it
	// wrote: that text takes the place of both the arguments and the result.
	const written = useMemo(() => {
		if (name.toLowerCase() !== "write") return undefined;
		const content = args.content;
		return typeof content === "string" && content.trim() ? content : undefined;
	}, [name, args]);
	const patch = useMemo(() => diffPatchFromDetails(details), [details]);
	// Only the newest collapsed, non-diff chip displays a text preview. Avoid
	// scanning and retaining a slice of every historical result on session open.
	const preview = useMemo(
		() => (latest && !open && !patch ? previewToolOutput(name, written ?? output) : undefined),
		[latest, open, patch, name, written, output],
	);
	// The patch doubles as the line tally: bash already shows its command in the
	// heading, and edit shows its file there, so arguments are not repeated below.
	const diffStat = useMemo(() => {
		if (!patch) return undefined;
		const parsed = countDiffChanges(patch);
		return parsed.additions + parsed.deletions > 0 ? { added: parsed.additions, removed: parsed.deletions } : undefined;
	}, [patch]);
	const showArguments = !HEADLINE_ARG_TOOLS.has(name.toLowerCase());
	// A command is the one headline the user has to be able to read in full: the
	// heading is a single ellipsized line, so opening the chip prints the raw
	// command above the result (a multi-line script stays multi-line). Other
	// headline arguments stay folded: the result or patch already follows them.
	const showCommand = open && headline?.key === "command" && !showArguments;

	return (
		<div
			className="tool-chip"
			data-status={status}
			data-latest={latest ? "true" : undefined}
			data-diffstat={diffStat ? "true" : undefined}
		>
			<button className="tool-chip-header" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
				<DisclosureIcon expanded={open} />
				<span className="tool-name">{name}</span>
				<span className="tool-summary" title={headline?.value}>
					{summary}
				</span>
				{diffStat ? (
					<span className="tool-diffstat" title={t("tool.changedLines", diffStat)}>
						<span className="tool-diffstat-added">+{diffStat.added}</span>
						<span className="tool-diffstat-removed">−{diffStat.removed}</span>
					</span>
				) : null}
				{typeof durationMs === "number" && status !== "running" ? (
					<span className="tool-duration">{(durationMs / 1000).toFixed(1)}s</span>
				) : null}
				<span className="tool-status" data-status={status}>
					{t(
						status === "running"
							? "tool.statusRunning"
							: status === "success"
								? "tool.statusSuccess"
								: "tool.statusError",
					)}
				</span>
			</button>
			{displayKey && (open || latest) && !deferred ? (
				<div className="tool-chip-body hint">
					{t(deferred === null ? "transcript.contentUnavailable" : "transcript.loadingContent")}
				</div>
			) : null}
			{images && images.length > 0 && (open || latest) ? (
				<div className="tool-images">
					{images.map((image, index) => (
						<ZoomableImage
							key={index}
							className="tool-image"
							src={`data:${image.mimeType};base64,${image.data}`}
							alt={t("tool.imageAlt")}
						/>
					))}
				</div>
			) : null}
			{open ? (
				<div className={patch ? "tool-chip-body tool-chip-diff" : "tool-chip-body"}>
					{showCommand ? <pre className="tool-pre tool-command">{headline?.value}</pre> : null}
					{showArguments && Object.keys(args).length > 0 ? (
						// No caption: the heading already names the call, and a divider keeps
						// the arguments apart from the result that follows.
						<pre className="tool-pre tool-arguments">{prettyArgs(args)}</pre>
					) : null}
					{patch ? (
						// The heading already names the file and tallies its lines, so the diff opens
						// without a label or a second set of totals above it.
						<ToolDiff name={name} patch={patch} />
					) : written ? (
						// The header already reports success; the body is the written file.
						<pre className="tool-pre">{written}</pre>
					) : output ? (
						<pre className="tool-pre">{output}</pre>
					) : displayKey && !deferred ? null : status === "running" ? (
						<pre className="tool-pre">{t("tool.running")}</pre>
					) : (
						<pre className="tool-pre">{t("tool.noOutput")}</pre>
					)}
				</div>
			) : latest && patch ? (
				// The newest edit keeps its diff visible without a click, exactly as
				// its text preview would; the cap lives in the stylesheet.
				<div className="tool-chip-body tool-chip-preview tool-chip-diff" onClick={() => setOpen(true)}>
					<ToolDiff name={name} patch={patch} />
				</div>
			) : latest && preview ? (
				<div className="tool-chip-body tool-chip-preview" onClick={() => setOpen(true)}>
					<pre className="tool-pre">{preview.text}</pre>
					{preview.hiddenLines > 0 ? (
						<div className="tool-preview-hint">
							{t(preview.position === "before" ? "tool.hiddenBefore" : "tool.hiddenAfter", {
								count: preview.hiddenLines,
							})}
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
});

interface ThinkingProps {
	text: string;
	streaming?: boolean;
	/** True for the newest thought; older ones fold down to their summary line. */
	latest?: boolean;
}

export const Thinking = memo(function Thinking({ text, streaming, latest = false }: ThinkingProps) {
	const t = useT();
	// Only the newest reasoning stays opened: a long session would otherwise be a
	// wall of half-finished thoughts. Older blocks fold to `思考过程 / thought`.
	const [open, setOpen] = useState(latest);
	// An explicit click on the summary wins over the automatic unfolding: the
	// active block follows the transcript, everything the user touched stays put.
	const touched = useRef(false);
	useEffect(() => {
		if (!touched.current) setOpen(latest);
	}, [latest]);
	if (!/\S/.test(text)) return null;
	return (
		<details
			className="thinking"
			open={open}
			onToggle={(event) => {
				// `toggle` also fires when the state above closes the block.
				if (event.currentTarget.open === open) return;
				touched.current = true;
				setOpen(event.currentTarget.open);
			}}
		>
			<summary>
				<DisclosureIcon expanded={open} />
				{streaming ? t("message.thinking") : t("message.thought")}
			</summary>
			<div className="thinking-body">{text}</div>
		</details>
	);
});
