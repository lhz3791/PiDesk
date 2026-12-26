import { useEffect, useState } from "react";

import type { KernelId, SkillPreview, SkillSummary } from "@shared/protocol/types";
import { useT } from "../../../i18n";
import { useEscapeToClose } from "../../../shared/lib/use-dismiss";
import { ChevronRightIcon, DialogBackdrop } from "../../../shared/ui";

interface SkillsProps {
	kernel: KernelId;
	cwd: string;
	onClose: () => void;
}

export function SkillsDialog({ kernel, cwd, onClose }: SkillsProps) {
	const t = useT();
	const [rows, setRows] = useState<SkillSummary[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [revision, setRevision] = useState(0);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<SkillSummary | null>(null);

	useEffect(() => {
		let cancelled = false;
		window.pi.listSkills(kernel, cwd).then(
			(next) => {
				if (!cancelled) setRows(next);
			},
			() => {
				if (!cancelled) setFailed(true);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [kernel, cwd, revision]);

	useEscapeToClose(onClose, { enabled: !selected });
	const refresh = () => {
		setRows(null);
		setFailed(false);
		setRevision((n) => n + 1);
	};

	if (selected) {
		return (
			<SkillDetails
				kernel={kernel}
				cwd={cwd}
				skill={selected}
				onClose={() => setSelected(null)}
				onDeleted={() => {
					setSelected(null);
					refresh();
				}}
			/>
		);
	}

	const search = query.toLowerCase().trim();
	const matches = rows?.filter((row) =>
		[row.name, row.description, row.path].some((s) => s.toLowerCase().includes(search)),
	);
	return (
		<DialogBackdrop onDismiss={onClose}>
			<div className="dialog mcp-dialog" role="dialog" aria-modal="true" aria-label={t("app.skills")}>
				<div className="dialog-header">{t("app.skills")}</div>
				<div className="dialog-body">
					{rows?.length ? (
						<input
							type="search"
							aria-label={t("skills.search")}
							placeholder={t("skills.search")}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					) : null}
					{failed ? (
						<div className="workspace-error" role="alert">
							{t("skills.loadFailed")}
						</div>
					) : matches?.length ? (
						<div className="mcp-list">
							{matches.map((row) => (
								<button key={row.id} className="mcp-server skill-row" title={row.path} onClick={() => setSelected(row)}>
									<span className="mcp-server-main">
										<span className="mcp-server-name">{row.name}</span>
										{row.description ? <span className="skill-description">{row.description}</span> : null}
										<span className="mcp-server-detail">{row.path}</span>
									</span>
									<span className="mcp-server-kind">{t(`skills.${row.scope}`)}</span>
									{row.kind === "link" ? <span className="mcp-server-kind">{t("skills.link")}</span> : null}
									<ChevronRightIcon />
								</button>
							))}
						</div>
					) : (
						<div className="mcp-empty">
							{!rows ? t("skills.loading") : rows.length ? t("skills.noMatch") : t("skills.empty")}
						</div>
					)}
				</div>
				<div className="dialog-footer">
					<button className="text-button" disabled={!rows && !failed} onClick={refresh}>
						{t("skills.refresh")}
					</button>
					<button className="text-button" onClick={onClose}>
						{t("dialog.close")}
					</button>
				</div>
			</div>
		</DialogBackdrop>
	);
}

function SkillDetails({
	kernel,
	cwd,
	skill,
	onClose,
	onDeleted,
}: SkillsProps & { skill: SkillSummary; onDeleted: () => void }) {
	const t = useT();
	const [preview, setPreview] = useState<SkillPreview | null>(null);
	const [error, setError] = useState<"skills.readFailed" | "skills.deleteFailed" | null>(null);
	const [confirm, setConfirm] = useState(false);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		let cancelled = false;
		window.pi.readSkill(kernel, cwd, skill.id).then(
			(next) => {
				if (!cancelled) setPreview(next);
			},
			() => {
				if (!cancelled) setError("skills.readFailed");
			},
		);
		return () => {
			cancelled = true;
		};
	}, [kernel, cwd, skill.id]);

	const back = () => {
		if (busy) return;
		if (confirm) setConfirm(false);
		else onClose();
	};
	useEscapeToClose(back);

	const remove = async () => {
		if (busy || !confirm || !preview) return;
		setBusy(true);
		try {
			await window.pi.deleteSkill(kernel, cwd, skill.id);
			onDeleted();
		} catch {
			setConfirm(false);
			setBusy(false);
			setError("skills.deleteFailed");
		}
	};

	return (
		<DialogBackdrop onDismiss={back}>
			<div className="dialog mcp-dialog" role="dialog" aria-modal="true" aria-label={skill.name}>
				<div className="dialog-header skill-title">
					{skill.name} · {t(`skills.${skill.scope}`)}
				</div>
				<div className="dialog-body">
					<div className="skill-path">{skill.path}</div>
					{confirm ? (
						<div className="skill-warning" role="alert">
							{t(`skills.delete.${skill.kind}`)}
							{skill.scope === "shared" ? <> {t("skills.sharedWarning")}</> : null}
						</div>
					) : preview ? (
						<SkillContent preview={preview} />
					) : error ? null : (
						<div className="mcp-empty">{t("skills.loading")}</div>
					)}
					{error ? (
						<div className="workspace-error" role="alert">
							{t(error)}
						</div>
					) : null}
				</div>
				<div className="dialog-footer">
					{confirm ? (
						<button className="text-button" data-variant="danger" disabled={busy} onClick={() => void remove()}>
							{t("skills.confirm")}
						</button>
					) : null}
					<button className="text-button" disabled={busy} onClick={back}>
						{confirm ? t("dialog.cancel") : t("skills.back")}
					</button>
					{preview && !confirm && !error ? (
						<button className="text-button" data-variant="danger" onClick={() => setConfirm(true)}>
							{t("skills.delete")}
						</button>
					) : null}
				</div>
			</div>
		</DialogBackdrop>
	);
}

export function SkillContent({ preview }: { preview: SkillPreview }) {
	const t = useT();
	// Keep instructions inert, including embedded HTML, external images and links.
	return (
		<>
			<pre className="skill-content" tabIndex={0}>
				{preview.content}
			</pre>
			{preview.truncated ? <span>{t("skills.truncated")}</span> : null}
		</>
	);
}
