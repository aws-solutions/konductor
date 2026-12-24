// SPDX-License-Identifier: Apache-2.0
import { BaseEdge, type EdgeProps } from '@xyflow/react';
/**
 * How far in from the left edge of a card its loop ports sit, which
 * `canvas.css` sets too, how far left of the cards the back edge runs, and how
 * far it drops and rises.
 */
const PORT_INSET = 16;
const SIDE_GAP = 32;
const DROP = 14;

/**
 * The path of a loop's back edge: down from the loop port of the tail, left
 * past the cards, up past the top of the entry, and into its loop port from
 * above. When the entry is the tail, the same path is a loop on that card.
 */
export function backLoopGeometry({
  sourceX,
  sourceY,
  targetX,
  targetY,
}: {
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
}) {
  const leftX = Math.min(sourceX, targetX) - PORT_INSET - SIDE_GAP;
  const lowY = sourceY + DROP;
  const highY = targetY - DROP;
  return {
    labelX: leftX,
    labelY: (lowY + highY) / 2,
    path: [
      `M ${sourceX} ${sourceY}`,
      `V ${lowY}`,
      `H ${leftX}`,
      `V ${highY}`,
      `H ${targetX}`,
      `V ${targetY}`,
    ].join(' '),
  };
}

/** The back edge of a loop, from its tail to its entry, labelled with its passes. */
export function BackLoopEdge({
  sourceX,
  sourceY,
  targetX,
  targetY,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
  markerEnd,
  style,
}: EdgeProps) {
  const geometry = backLoopGeometry({ sourceX, sourceY, targetX, targetY });
  return (
    <BaseEdge
      path={geometry.path}
      label={label}
      labelX={geometry.labelX}
      labelY={geometry.labelY}
      labelStyle={labelStyle}
      labelShowBg={labelShowBg}
      labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding}
      labelBgBorderRadius={labelBgBorderRadius}
      markerEnd={markerEnd}
      style={style}
    />
  );
}
