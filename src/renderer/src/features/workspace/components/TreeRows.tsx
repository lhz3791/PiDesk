import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { nextTreeWindow, type TreeWindow } from "../lib/tree-window";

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
	const [range, setRange] = useState<TreeWindow>({ start: 0, count: INITIAL_COUNT, stride: 0 });

	useLayoutEffect(() => {
		const node = list.current;
		const viewport = node?.parentElement;
		if (!node || !viewport) return;

		// All tree buttons are single-line. Measure the actual gap and line box
		// together so zoom and font changes do not accumulate a scroll offset.
		let stride = 0;
		const update = () => {
			if (!stride) return;
			setRange((prev) => nextTreeWindow(prev, rows.length, stride, viewport.clientHeight, viewport.scrollTop));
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
