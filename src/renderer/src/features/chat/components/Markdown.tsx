import { memo, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { useT } from "../../../i18n";
import { DisclosureIcon, ZoomableImage } from "../../../shared/ui";
import { ToolSummary } from "./ToolSummary";
import { highlightCode } from "../../../shared/lib/highlight";
import { splitStreamedSegments } from "../lib/stream-markdown";
import { cacheSettledMarkdown } from "../lib/markdown-cache";
import { remarkHtmlImages } from "../lib/markdown-html-images";
import { remarkHtmlAudio } from "../lib/markdown-html-audio";
import { markdownUrlTransform } from "../lib/markdown-image";
import { isAudioMarkdownTarget } from "../lib/markdown-audio";
import { useHistoryContent } from "../lib/use-history-content";
import { useToolDisclosure } from "./ToolDisclosures";
import { useStickyDisclosure } from "../lib/use-sticky-disclosure";
import { MarkdownImage } from "./MarkdownImage";
import { MarkdownLink } from "./MarkdownLink";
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

export { isExternalHref } from "../lib/markdown-link";

const SHARED_MARKDOWN_ELEMENTS = {
	a: MarkdownLink,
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
function AssistantLink({ href, children }: { href?: string; children?: React.ReactNode }) {
	return (
		<MarkdownLink href={href} previewHtml>
			{children}
		</MarkdownLink>
	);
}
const ASSISTANT_COMPONENTS = { ...MARKDOWN_COMPONENTS, a: AssistantLink };
const LIVE_MARKDOWN_COMPONENTS = { ...ASSISTANT_COMPONENTS, code: LiveCodeBlock };

/**
 * The parsing part of `Markdown` without its wrapper element, so a streamed
 * message can render its settled prefix and its live tail as two bodies inside
 * one `.markdown` block.
 */
const MarkdownBody = memo(function MarkdownBody({
	text,
	live,
	assistant,
}: MarkdownProps & { live?: boolean; assistant?: boolean }) {
	return (
		<ReactMarkdown
			remarkPlugins={live ? LIVE_PLUGINS : REMARK_PLUGINS}
			components={live ? LIVE_MARKDOWN_COMPONENTS : assistant ? ASSISTANT_COMPONENTS : MARKDOWN_COMPONENTS}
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
export const Markdown = memo(function Markdown({ text, assistant }: MarkdownProps & { assistant?: boolean }) {
	return (
		<div className="markdown">
			<MarkdownBody text={text} assistant={assistant} />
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
	callId?: string;
	displayKey?: string;
	name: string;
	args: Record<string, unknown>;
	status: "pending" | "running" | "success" | "error";
	output: string;
	/** Image blocks returned by the tool, shown even while the chip is collapsed. */
	images?: ImageContent[];
	/** Structured result (`details` on pi's tool result); `edit` carries its patch here. */
	details?: unknown;
	compact?: boolean;
	/** Allow a bounded preview inside an explicitly opened group. */
	latest?: boolean;
}

const ARG_PREVIEW_KEYS = [
	"command",
	"cmd",
	"pattern",
	"query",
	"path",
	"filePath",
	"file_path",
	"url",
	"name",
	"description",
];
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
export function headlineArgument(args: Record<string, unknown>): { key: string; value: string } | undefined {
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
	callId,
	name,
	args,
	status,
	displayKey,
	output: inlineOutput,
	images: inlineImages,
	details,
	compact = false,
	latest = false,
}: ToolChipProps) {
	const t = useT();
	const [open, setOpen] = useToolDisclosure(callId);
	const { chipRef, sticky, stuck, prepareToggle } = useStickyDisclosure(open, compact);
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
	const showArguments = !HEADLINE_ARG_TOOLS.has(name.toLowerCase());
	// A command is the one headline the user has to be able to read in full: the
	// heading is a single ellipsized line, so opening the chip prints the raw
	// command above the result (a multi-line script stays multi-line). Other
	// headline arguments stay folded: the result or patch already follows them.
	const showCommand = open && (headline?.key === "command" || headline?.key === "cmd") && !showArguments;

	return (
		<div ref={chipRef} className="tool-chip" data-status={status} data-latest={latest ? "true" : undefined}>
			<button
				type="button"
				className="tool-chip-header"
				aria-expanded={open}
				data-sticky={sticky ? "true" : undefined}
				data-stuck={stuck ? "true" : undefined}
				onClick={() => {
					prepareToggle(!open);
					setOpen(!open);
				}}
			>
				{compact && !open ? (
					<ToolSummary
						count={1}
						pending={status === "pending"}
						title={status === "running" || !summary ? name : `${name} ${summary}`}
						running={status === "running" ? 1 : 0}
						failed={status === "error" ? 1 : 0}
						input={headline?.value || name}
					/>
				) : (
					<>
						<span className="tool-name" title={name}>
							{name}
						</span>
						<span className="tool-summary" title={headline?.value}>
							{summary}
						</span>
						{status === "running" || status === "error" ? (
							<span className="tool-status" data-status={status}>
								{t(status === "running" ? "tool.statusRunning" : "tool.statusError")}
							</span>
						) : null}
						<DisclosureIcon expanded={open} size={12} />
					</>
				)}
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
	/** Only this block is still receiving reasoning tokens. */
	active?: boolean;
}

export const Thinking = memo(function Thinking({ text, active = false }: ThinkingProps) {
	const t = useT();
	// A manual toggle overrides the default without changing the activity label.
	const [manual, setManual] = useState<boolean>();
	const open = manual ?? active;
	if (!/\S/.test(text)) return null;
	return (
		<details
			className="thinking"
			open={open}
			onToggle={(event) => {
				// Native toggle events also fire for programmatic changes to open.
				if (event.currentTarget.open !== open) setManual(event.currentTarget.open);
			}}
		>
			<summary>
				<DisclosureIcon expanded={open} />
				{active ? t("message.thinking") : t("message.thought")}
			</summary>
			<div className="thinking-body">{text}</div>
		</details>
	);
});
