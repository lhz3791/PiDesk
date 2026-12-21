import { useRef, useState } from "react";

import { useT } from "../../i18n";
import { PauseIcon, PlayIcon } from "./icons";

/** Formats seconds as `m:ss` (or `h:mm:ss` for long clips); invalid/negative values show `0:00`. */
export function formatAudioTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	const tail = `${minutes}:${String(secs).padStart(2, "0")}`;
	return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : tail;
}

/**
 * Compact audio player with our own controls.
 *
 * The WebKitGTK native media controls keep a spinner while `preload="metadata"`
 * leaves the network state loading, and they clash with the app chrome, so the
 * `<audio>` element stays invisible and play/pause, seek and time are drawn here.
 */
export function AudioPlayer({
	src,
	label,
	title,
	className,
	ariaLabel,
}: {
	src: string;
	label?: string;
	title?: string;
	className?: string;
	ariaLabel?: string;
}) {
	const t = useT();
	const audioRef = useRef<HTMLAudioElement | null>(null);
	// The element is recreated by keying it on `src`; the transport state is
	// tagged with the source it belongs to so a new source starts clean without
	// an effect resetting state after paint.
	const initial = { src, playing: false, duration: 0, current: 0, ready: false, failed: false };
	const [state, setState] = useState(initial);
	const active = state.src === src ? state : initial;
	const { playing, duration, current, ready, failed } = active;
	// Functional update: media events can fire in the same tick (`loadedmetadata`
	// then `durationchange`), and merging against a stale closure would drop fields.
	const update = (patch: Partial<typeof active>) =>
		setState((prev) => {
			const base = prev.src === src ? prev : initial;
			return { ...base, ...patch };
		});

	const toggle = () => {
		const audio = audioRef.current;
		if (!audio || failed) return;
		if (audio.paused) {
			void audio.play().catch((error: unknown) => {
				if (audioRef.current !== audio) return;
				if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError") return;
				update({ playing: false, failed: true });
			});
		} else {
			audio.pause();
		}
	};

	const seek = (next: number) => {
		const audio = audioRef.current;
		if (!audio || !ready || duration <= 0) return;
		const clamped = Math.min(Math.max(next, 0), duration);
		audio.currentTime = clamped;
		update({ current: clamped });
	};

	const seekDisabled = !ready || !Number.isFinite(duration) || duration <= 0;
	const percent = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
	const dataState = failed ? "error" : ready ? "ready" : "loading";
	const classes = className ? `audio-player ${className}` : "audio-player";
	const groupLabel = ariaLabel ?? title ?? label ?? t("audio.playLabel");

	return (
		<span
			className={classes}
			role="group"
			aria-label={groupLabel}
			data-state={dataState}
			data-playing={playing ? "true" : undefined}
			data-titled={label ? "true" : undefined}
		>
			<button
				type="button"
				className="audio-player-toggle"
				disabled={failed}
				aria-label={playing ? t("audio.pause") : t("audio.play")}
				title={playing ? t("audio.pause") : t("audio.play")}
				onClick={toggle}
			>
				{playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
			</button>
			<span className="audio-player-body">
				{label ? (
					<span className="audio-player-meta">
						<span className="audio-player-label" title={title ?? label}>
							{label}
						</span>
						{!failed ? (
							<span className="audio-player-time">
								{formatAudioTime(current)} / {duration > 0 ? formatAudioTime(duration) : "--:--"}
							</span>
						) : null}
					</span>
				) : null}
				{failed ? (
					<span className="audio-player-failed">{t("audio.failed")}</span>
				) : (
					<span className="audio-player-controls">
						<span className="audio-player-scrubber" data-disabled={seekDisabled ? "true" : undefined}>
							<span className="audio-player-rail" aria-hidden="true">
								<span className="audio-player-fill" style={{ width: `${percent}%` }} />
								<span className="audio-player-thumb" style={{ left: `${percent}%` }} />
							</span>
							<input
								type="range"
								className="audio-player-track"
								min={0}
								max={duration > 0 ? duration : 1}
								step="any"
								value={Math.min(current, duration > 0 ? duration : 0)}
								disabled={seekDisabled}
								aria-label={t("audio.seek")}
								onChange={(event) => seek(Number(event.currentTarget.value))}
							/>
						</span>
						{!label ? (
							<span className="audio-player-time">
								{formatAudioTime(current)} / {duration > 0 ? formatAudioTime(duration) : "--:--"}
							</span>
						) : null}
					</span>
				)}
			</span>
			<audio
				key={src}
				ref={audioRef}
				src={src}
				preload={src.startsWith("data:") ? "auto" : "metadata"}
				title={title ?? label}
				onLoadedMetadata={(event) => {
					const next = event.currentTarget.duration;
					update({ ready: true, ...(Number.isFinite(next) && next > 0 ? { duration: next } : {}) });
				}}
				onDurationChange={(event) => {
					const next = event.currentTarget.duration;
					if (Number.isFinite(next) && next > 0) update({ duration: next });
				}}
				onCanPlay={() => update({ ready: true })}
				onTimeUpdate={(event) => update({ current: event.currentTarget.currentTime })}
				onPlay={() => update({ playing: true })}
				onPause={() => update({ playing: false })}
				onEnded={() => update({ playing: false, current: 0 })}
				onError={() => update({ playing: false, failed: true })}
			/>
		</span>
	);
}
