import { Icon } from "../../../shared/ui";

export function DefaultCheckIcon({ size = 14, checked = false }: { size?: number; checked?: boolean }) {
	return (
		<Icon size={size}>
			<circle cx="12" cy="12" r="9" className={checked ? "icon-surface" : undefined} />
			{checked ? <path d="m8 12 2.8 2.8 5.4-5.6" /> : null}
		</Icon>
	);
}

export function KernelIcon({ size = 16 }: { size?: number }) {
	return (
		<Icon size={size} className="kernel-icon">
			<path d="M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3" />
			<rect className="icon-surface" x="5" y="5" width="14" height="14" rx="3" />
			<rect x="9" y="9" width="6" height="6" rx="1.25" fill="currentColor" stroke="none" />
		</Icon>
	);
}

export function ProviderIcon() {
	return (
		<Icon>
			<path
				className="icon-surface"
				d="M10 3q2-1 4 0l6 3.5q1 .6 1 2v7q0 1.4-1 2L14 21q-2 1-4 0l-6-3.5q-1-.6-1-2v-7q0-1.4 1-2Z"
			/>
			<path d="m3.5 7.5 8.5 4.7 8.5-4.7M12 12.2v9" />
		</Icon>
	);
}

export function McpIcon() {
	return (
		<Icon>
			<path className="icon-surface" d="M5 9h14v2a7 7 0 0 1-14 0Z" />
			<path d="M8.5 3v6m7-6v6M12 18v3" />
		</Icon>
	);
}

export function SkillsIcon() {
	return (
		<Icon>
			<path className="icon-surface" d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1Z" />
			<path d="M12 6v14M5 9l4 1m6 0 4-1" />
		</Icon>
	);
}

export function GlobeIcon() {
	return (
		<Icon>
			<circle cx="12" cy="12" r="9.5" />
			<ellipse cx="12" cy="12" rx="4" ry="9.5" />
			<path d="M3 12h18" />
		</Icon>
	);
}

export function ContrastIcon() {
	return (
		<Icon>
			<circle cx="12" cy="12" r="9.5" />
			<path d="M12 2.5a9.5 9.5 0 0 1 0 19Z" fill="currentColor" stroke="none" />
		</Icon>
	);
}

export function SunIcon() {
	return (
		<Icon size={14}>
			<circle className="icon-surface" cx="12" cy="12" r="4" />
			<path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
		</Icon>
	);
}

export function MoonIcon() {
	return (
		<Icon size={14}>
			<path className="icon-surface" d="M21 14a9.2 9.2 0 1 1-11-11 8 8 0 0 0 11 11Z" />
		</Icon>
	);
}

export function RemoteIcon({ size = 16 }: { size?: number }) {
	return (
		<Icon size={size}>
			<rect className="icon-surface" x="7" y="2.5" width="10" height="19" rx="2.5" />
			<path d="M10.5 18.5h3" />
			<path d="M3.5 9.5a5 5 0 0 0 0 5M20.5 9.5a5 5 0 0 1 0 5" />
		</Icon>
	);
}

export function PhoneIcon({ size = 16 }: { size?: number }) {
	return (
		<Icon size={size}>
			<rect className="icon-surface" x="6.5" y="2.5" width="11" height="19" rx="2.5" />
			<path d="M10.5 18.5h3" />
		</Icon>
	);
}

export function UnlinkIcon({ size = 16 }: { size?: number }) {
	return (
		<Icon size={size}>
			<path d="M10 13a4.5 4.5 0 0 0 6.3.5l2.2-2.2a4.5 4.5 0 0 0-6.4-6.4l-1.1 1.1" />
			<path d="M14 11a4.5 4.5 0 0 0-6.3-.5l-2.2 2.2a4.5 4.5 0 0 0 6.4 6.4l1.1-1.1" />
			<path d="M3.5 3.5l17 17" />
		</Icon>
	);
}

export function QrPlaceholderIcon({ size = 40 }: { size?: number }) {
	return (
		<svg
			className="ui-icon"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.35}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			<rect x="3" y="3" width="7" height="7" rx="1.75" />
			<rect x="14" y="3" width="7" height="7" rx="1.75" />
			<rect x="3" y="14" width="7" height="7" rx="1.75" />
			<rect x="5.5" y="5.5" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" />
			<rect x="16.5" y="5.5" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" />
			<rect x="5.5" y="16.5" width="2" height="2" rx="0.5" fill="currentColor" stroke="none" />
			<rect x="14" y="14" width="2.75" height="2.75" rx="0.8" fill="currentColor" stroke="none" />
			<rect x="18.25" y="14" width="2.75" height="2.75" rx="0.8" fill="currentColor" stroke="none" />
			<rect x="14" y="18.25" width="2.75" height="2.75" rx="0.8" fill="currentColor" stroke="none" />
			<rect x="18.25" y="18.25" width="2.75" height="2.75" rx="0.8" fill="currentColor" stroke="none" />
		</svg>
	);
}
