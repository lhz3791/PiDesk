import { useEffect, useRef, useState } from "react";

import { usePiStore } from "../../../app/store";
import type { Notice, NoticeLevel } from "../../../app/store-types";
import { useT } from "../../../i18n";
import { isNodeVersionError } from "../../../shared/lib/error-display";
import { ChevronDownIcon, ChevronUpIcon, CrossIcon, Icon } from "../../../shared/ui";

function NoticeSymbol({ level }: { level: NoticeLevel }) {
	return (
		<Icon size={17} className="notice-symbol">
			<circle cx="12" cy="12" r="9" />
			{level === "success" ? (
				<path d="m8 12 2.7 2.7L16 9.4" />
			) : level === "info" ? (
				<path d="M12 11v5m0-9v.2" />
			) : (
				<path d="M12 8v5m0 3v.2" />
			)}
		</Icon>
	);
}

export function NoticeToast({ notice }: { notice: Notice }) {
	const t = useT();
	const dismiss = usePiStore((state) => state.dismissNotice);
	const body = useRef<HTMLDivElement>(null);
	const [expanded, setExpanded] = useState(false);
	const [hovered, setHovered] = useState(false);
	const [clipped, setClipped] = useState(false);
	// A stack trace arrives one stderr line at a time, after the toast was created.
	const outdated = notice.message === t("store.upstreamError") && isNodeVersionError(notice.detail);
	const detail = outdated ? undefined : notice.detail?.trim();
	const summary = detail?.split(/[\r\n]/, 1)[0];
	const toggleLabel = t(expanded ? "notice.collapse" : "notice.expand");

	// A single line may still be clipped when the chat column narrows.
	useEffect(() => {
		const node = body.current;
		if (!node || expanded || summary !== detail) return;
		const observer = new ResizeObserver(() => {
			setClipped(
				Array.from(node.children).some(
					(line) => line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight,
				),
			);
		});
		observer.observe(node);
		return () => observer.disconnect();
	}, [expanded, summary, detail]);

	useEffect(() => {
		if (notice.level === "error" || expanded || hovered) return;
		const timer = window.setTimeout(() => dismiss(notice.id), 6000);
		return () => window.clearTimeout(timer);
	}, [notice.id, notice.level, expanded, hovered, dismiss]);

	return (
		<div
			className="notice"
			data-level={notice.level}
			data-expanded={expanded}
			onMouseEnter={() => setHovered(true)}
			onMouseLeave={() => setHovered(false)}
		>
			<NoticeSymbol level={notice.level} />
			<div className="notice-body" ref={body} role={notice.level === "error" ? "alert" : "status"}>
				<div className="notice-message">{outdated ? t("kernel.add.node") : notice.message}</div>
				{detail ? <div className="notice-detail">{expanded ? detail : summary}</div> : null}
			</div>
			<div className="notice-actions">
				{summary !== detail || clipped || expanded ? (
					<button
						aria-expanded={expanded}
						aria-label={toggleLabel}
						title={toggleLabel}
						onClick={() => setExpanded(!expanded)}
					>
						{expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
					</button>
				) : null}
				<button onClick={() => dismiss(notice.id)} title={t("notice.dismiss")} aria-label={t("notice.dismiss")}>
					<CrossIcon size={14} />
				</button>
			</div>
		</div>
	);
}

export function Notices() {
	const t = useT();
	const notices = usePiStore((state) => state.notices);
	const trustNotice = usePiStore((state) => state.trustNotice);
	const rememberProjectTrust = usePiStore((state) => state.rememberProjectTrust);
	const dismissTrustNotice = usePiStore((state) => state.dismissTrustNotice);

	if (notices.length === 0 && !trustNotice) return null;

	return (
		<div className="notice-stack">
			{/* Opening a workspace already approved its pi resources, so this is an
			    FYI with an opt-out — not a gate the user must clear. */}
			{trustNotice ? (
				<div className="notice" data-level="info" data-persistent="true">
					<div className="notice-body">
						<div>{t("trust.title")}</div>
						<div className="notice-detail">{t("trust.body")}</div>
						<div className="trust-actions">
							<button className="text-button" onClick={() => void rememberProjectTrust(true)}>
								{t("trust.allow")}
							</button>
							<button className="text-button" onClick={() => void rememberProjectTrust(false)}>
								{t("trust.deny")}
							</button>
						</div>
					</div>
					<button
						className="notice-close"
						onClick={dismissTrustNotice}
						title={t("notice.dismiss")}
						aria-label={t("notice.dismiss")}
					>
						<CrossIcon size={15} />
					</button>
				</div>
			) : null}
			{notices.map((notice) => (
				<NoticeToast key={notice.id} notice={notice} />
			))}
		</div>
	);
}
