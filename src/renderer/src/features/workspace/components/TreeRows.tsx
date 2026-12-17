import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

// Overscan keeps the next keyboard target mounted and lets short scrolls reuse
// the same DOM. Long trees otherwise make even changing "inert" expensive.
const BUFFER = 12;
const INITIAL_COUNT = 48;

interface TreeRowsProps<T> {
	rows: readonly T[];
	children: (row: T) => ReactNode;
}

export function TreeRows<T>({ rows, children }: TreeRowsProps<T>) {
	if (rows.length <= INITIAL_COUNT) return rows.map(children);
	return <WindowedRows rows={rows}>{children}</WindowedRows>;
}

function WindowedRows<T>({ rows, children }: TreeRowsProps<T>) {
	const list = useRef<HTMLDivElement>(null);
	const [range, setRange] = useState({ start: 0, count: INITIAL_COUNT, stride: 0 });

	useLayoutEffect(() => {
		const node = list.current;
		const viewport = node?.parentElement;
		if (!node || !viewport) return;

		// All tree buttons are single-line. Measure the actual gap and line box
		// together so zoom and font changes do not accumulate a scroll offset.
		let stride = 0;
		const update = () => {
			if (!stride) return;
			const top = Math.floor(viewport.scrollTop / stride);
			const count = Math.ceil(viewport.clientHeight / stride) + BUFFER * 2;
			const start = Math.max(0, Math.min(top - BUFFER, rows.length - count));
			setRange((prev) => {
				if (prev.count === count && prev.stride === stride && Math.abs(prev.start - start) < BUFFER / 2) return prev;
				return { start, count, stride };
			});
		};
		const measure = () => {
			const first = node.children[0];
			const second = node.children[1];
			if (!(first instanceof HTMLElement) || !(second instanceof HTMLElement)) return;
			stride = second.offsetTop - first.offsetTop;
			update();
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(viewport);
		viewport.addEventListener("scroll", update, { passive: true });
		return () => {
			observer.disconnect();
			viewport.removeEventListener("scroll", update);
		};
	}, [rows.length]);

	const start = Math.min(range.start, Math.max(0, rows.length - range.count));
	const end = Math.min(rows.length, start + range.count);
	return (
		<div
			className="tree-window"
			ref={list}
			style={{ paddingTop: start * range.stride, paddingBottom: (rows.length - end) * range.stride }}
		>
			{rows.slice(start, end).map(children)}
		</div>
	);
}
