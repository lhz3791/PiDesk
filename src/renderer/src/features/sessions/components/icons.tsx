import { FolderIcon, Icon } from "../../../shared/ui";

export function SelectIcon() {
	return (
		<Icon size={17}>
			<path d="m2.5 6.5 2.25 2.25L9 4.5M13 7h8M2.5 16l2.25 2.25L9 14M13 16.5h8" />
		</Icon>
	);
}

export function AddProjectIcon() {
	return <FolderIcon size={17} add />;
}

export function NewSessionIcon() {
	return (
		<Icon>
			<path className="icon-surface" d="M2.5 11.5q0-9 9.5-9t9.5 9-9.5 9q-2 0-4-.6L3 21.5l1.3-4.8q-1.8-2-1.8-5.2Z" />
			<path className="icon-detail" d="M12 8v7m-3.5-3.5h7" />
		</Icon>
	);
}

export function NewSplitSessionIcon() {
	return (
		<Icon>
			<rect className="icon-surface" x="2" y="4" width="20" height="16" rx="4" />
			<path d="M10 4v16" />
			<path className="icon-detail" d="M16 9v6m-3-3h6" />
		</Icon>
	);
}

export function ToggleAllIcon({ allSelected }: { allSelected: boolean }) {
	return (
		<Icon size={17}>
			<rect className="icon-surface" x="3" y="3" width="18" height="18" rx="5" />
			{allSelected ? <path d="M8 12h8" /> : <path d="m7.5 12 3 3 6-6" />}
		</Icon>
	);
}

export function ArchiveIcon() {
	return (
		<Icon size={18}>
			<path className="icon-surface" d="M4.5 8.5V16q0 4.5 4.5 4.5h6q4.5 0 4.5-4.5V8.5" />
			<rect x="2.5" y="3.5" width="19" height="5" rx="2" />
			<path className="icon-detail" d="M10 13h4" />
		</Icon>
	);
}
