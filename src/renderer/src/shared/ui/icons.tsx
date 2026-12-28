import type { ReactNode } from "react";

import type { HarnessId } from "@shared/domain/harness";

interface IconSize {
	size?: number;
}

/** Small controls need a heavier stroke to survive rasterization at 1x. */
export function Icon({ size = 16, className, children }: IconSize & { className?: string; children: ReactNode }) {
	return (
		<svg
			className={className ? `ui-icon ${className}` : "ui-icon"}
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={size <= 11 ? 2.4 : size <= 14 ? 2.1 : 1.85}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			{children}
		</svg>
	);
}

export function CrossIcon({ size = 12 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m5.5 5.5 13 13m0-13-13 13" />
		</Icon>
	);
}

export function PanelIcon({ side, open }: { side: "left" | "right"; open: boolean }) {
	return (
		<Icon size={16}>
			<rect x="3" y="3" width="18" height="18" rx="1.7" />
			{open ? (
				<rect x={side === "left" ? 3 : 15} y="3" width="6" height="18" rx="1" fill="currentColor" stroke="none" />
			) : null}
			<path d={side === "left" ? "M9 3v18" : "M15 3v18"} />
		</Icon>
	);
}

export function ChevronLeftIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m15 5.5-6.5 6.5 6.5 6.5" />
		</Icon>
	);
}

export function ChevronRightIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m9 5.5 6.5 6.5L9 18.5" />
		</Icon>
	);
}

export function ChevronUpIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m5.5 15 6.5-6.5 6.5 6.5" />
		</Icon>
	);
}

export function ChevronDownIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m5.5 9 6.5 6.5L18.5 9" />
		</Icon>
	);
}

export function DisclosureIcon({ expanded, size = 11 }: IconSize & { expanded: boolean }) {
	return expanded ? <ChevronDownIcon size={size} /> : <ChevronRightIcon size={size} />;
}

export function ArrowUpIcon({ size = 15 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M12 20V4m-7 7 7-7 7 7" />
		</Icon>
	);
}

export function ArrowLeftIcon({ size = 15 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M21 12H3m7-7-7 7 7 7" />
		</Icon>
	);
}

export function HistoryIcon({ size = 16 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M3 4v5h5M3.4 9a9 9 0 1 1 .2 6.5" />
			<path className="icon-detail" d="M12 7.5V12l3.5 2" />
		</Icon>
	);
}

export function UsageIcon({ size = 16 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M4 19.5h16M6 15v-4m6 4V4m6 11V8" />
		</Icon>
	);
}

export function ForkIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<circle cx="6" cy="5.5" r="2.5" />
			<circle cx="6" cy="18.5" r="2.5" />
			<circle cx="18" cy="6.5" r="2.5" />
			<path d="M6 8v8m12-7c0 6-9 2-12 7" />
		</Icon>
	);
}

export function PlusIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M12 4v16M4 12h16" />
		</Icon>
	);
}

export function PencilIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path className="icon-surface" d="m4.4 14.9 11-11a3.3 3.3 0 0 1 4.7 4.7l-11 11L3 21z" />
			<path d="m14 5.5 4.5 4.5" />
		</Icon>
	);
}

export function DownloadIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
		</Icon>
	);
}

export function OpenExternalIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M10 4H8Q3 4 3 9v7q0 5 5 5h7q5 0 5-5v-2" />
			<path d="M14 3h7v7m0-7L10.5 13.5" />
		</Icon>
	);
}

export function UndoIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m8.5 4-5.5 5.5L8.5 15M3 9.5h12a5 5 0 0 1 0 10H9" />
		</Icon>
	);
}

export function CopyIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<rect className="icon-surface" x="8.5" y="8.5" width="12.5" height="12.5" rx="3.5" />
			<path d="M4.5 15C3.4 14.5 3 13.5 3 12V7q0-4 4-4h5q2.4 0 3 1.5" />
		</Icon>
	);
}

export function TrashIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M3 6h18M9 6V5q0-2 2-2h2q2 0 2 2v1M5 6l.8 11Q6 21 10 21h4q4 0 4.2-4L19 6" />
			<path d="M10 10.5v6m4-6v6" />
		</Icon>
	);
}

export function CheckIcon({ size = 13 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="m4 12 5.5 5.5L20 6.5" />
		</Icon>
	);
}

export function GearIcon({ size = 18 }: IconSize) {
	return (
		<Icon size={size}>
			<path
				className="icon-surface"
				d="M10 3.4Q10.4 2 12 2t2 1.4l.4 1.2 2.7 1.6 1.3-.3q1.5-.3 2.3 1.1t-.3 2.5l-.9 1v3l.9 1q1.1 1.1.3 2.5t-2.3 1.1l-1.3-.3-2.7 1.6-.4 1.2Q13.6 22 12 22t-2-1.4l-.4-1.2-2.7-1.6-1.3.3Q4.1 18.4 3.3 17t.3-2.5l.9-1v-3l-.9-1Q2.5 8.4 3.3 7t2.3-1.1l1.3.3 2.7-1.6Z"
			/>
			<circle className="icon-detail" cx="12" cy="12" r="3.25" />
		</Icon>
	);
}

export function ArrowRightIcon({ size = 15 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M3 12h18m-7-7 7 7-7 7" />
		</Icon>
	);
}

export function SearchIcon({ size = 18 }: IconSize) {
	return (
		<Icon size={size}>
			<circle cx="10.25" cy="10.25" r="7.25" />
			<path d="M15.5 15.5 21 21" />
		</Icon>
	);
}

export function FolderIcon({ size = 16, add = false, open }: IconSize & { add?: boolean; open?: boolean }) {
	if (open !== undefined) {
		return (
			<Icon size={size}>
				{open ? (
					<>
						<path d="M2.5 17.5 1.6 6.8A2.6 2.6 0 0 1 4.2 4H8c2 0 2.5 3 5 3h4.2a2.6 2.6 0 0 1 2.6 2.6v1" />
						<path d="M5 20a2.4 2.4 0 0 1-2.2-3.4l2.1-4.4a2.8 2.8 0 0 1 2.5-1.6h13a2 2 0 0 1 1.8 2.9l-2.4 5a2.7 2.7 0 0 1-2.4 1.5Z" />
					</>
				) : (
					<path d="M2.5 7a3 3 0 0 1 3-3H9c2 0 2.5 3 5 3h4.5a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3ZM2.5 10.5h19" />
				)}
			</Icon>
		);
	}
	return (
		<Icon size={size}>
			<path className="icon-surface" d="M2.5 8q0-4 4-4H9c2 0 2.5 3 5 3h3.5q4 0 4 4v5q0 4-4 4h-11q-4 0-4-4Z" />
			{add ? <path className="icon-detail" d="M12 10v6.5m-3.25-3.25h6.5" /> : null}
		</Icon>
	);
}

export function FileGlyph({ size = 16 }: IconSize) {
	return (
		<Icon size={size}>
			<path
				className="icon-surface"
				d="M4.5 7q0-4.5 4.5-4.5h3.5q1.5 0 2.5 1L18.5 7q1 1 1 2.5V17q0 4.5-4.5 4.5H9q-4.5 0-4.5-4.5Z"
			/>
			<path d="M13 3v3q0 3 3 3h3M9 15h6" />
		</Icon>
	);
}

export function RefreshIcon({ size = 16 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M20.5 4v5h-5m-12 11v-5h5M20 9a8.5 8.5 0 0 0-16 .5M4 15a8.5 8.5 0 0 0 16-.5" />
		</Icon>
	);
}

export function PlayIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<path d="M8 5.2v13.6L19 12 8 5.2Z" fill="currentColor" stroke="none" />
		</Icon>
	);
}

export function PauseIcon({ size = 14 }: IconSize) {
	return (
		<Icon size={size}>
			<rect x="6.5" y="5" width="3.5" height="14" rx="1.2" fill="currentColor" stroke="none" />
			<rect x="14" y="5" width="3.5" height="14" rx="1.2" fill="currentColor" stroke="none" />
		</Icon>
	);
}

/** Unified monochrome geometric logo marks matching PiDesk's `Icon` language. */
export function HarnessLogo({ harness, size = 14 }: IconSize & { harness: HarnessId }) {
	switch (harness) {
		case "pi":
			return (
				<Icon size={size} className="harness-logo">
					<path d="M4.5 7.2c3-.8 11-.8 15 0" />
					<path d="M9.2 7v10c0 1.4-.5 2.4-1.5 2.8" />
					<path d="M14.8 7v9.8c0 1.6.9 2.7 2.4 2.7.7 0 1.3-.2 1.8-.6" />
				</Icon>
			);
		case "opencode":
			return (
				<Icon size={size} className="harness-logo">
					<rect className="icon-surface" x="3.5" y="3.5" width="17" height="17" rx="3.5" />
					<rect x="8.5" y="8.5" width="7" height="7" rx="1.4" />
				</Icon>
			);
		case "codex":
			return (
				<Icon size={size} className="harness-logo">
					<path className="icon-surface" d="M12 2.7 19.6 7v10L12 21.3 4.4 17V7Z" />
					<path d="m8.6 9.6 2.8 2.4-2.8 2.4m4.4.1h2.6" />
				</Icon>
			);
		case "gemini":
			return (
				<Icon size={size} className="harness-logo">
					<path
						className="icon-surface"
						d="M12 2.5C12.8 8.2 15.8 11.2 21.5 12c-5.7.8-8.7 3.8-9.5 9.5-.8-5.7-3.8-8.7-9.5-9.5 5.7-.8 8.7-3.8 9.5-9.5Z"
					/>
				</Icon>
			);
		case "claude":
			return (
				<Icon size={size} className="harness-logo">
					<path d="M12 3v18M3 12h18M5.8 5.8l12.4 12.4M18.2 5.8 5.8 18.2" />
				</Icon>
			);
	}
}
