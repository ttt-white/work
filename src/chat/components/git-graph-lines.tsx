import type { GraphRow } from '@/chat/lib/git-graph';
import type { WorkspaceCommit } from '@/mygo';
const SWIMLANE_HEIGHT = 24;
const SWIMLANE_WIDTH = 11;
const SWIMLANE_CURVE_RADIUS = 5;
const SWIMLANE_NODE_Y = SWIMLANE_HEIGHT / 2;
const CIRCLE_RADIUS = 3.5;
const CIRCLE_STROKE_WIDTH = 1.5;

function graphColor(color: string): string {
  return `var(--${color})`;
}

function GraphPath({ d, color, strokeWidth = 1 }: { d: string; color: string; strokeWidth?: number }): React.JSX.Element {
  return <path d={d} fill="none" stroke={graphColor(color)} strokeLinecap="round" strokeWidth={strokeWidth} />;
}

export function GraphLines({
  item: historyItem,
  lane,
  head,
  visibleWidth,
  highlight,
  firstParent,
}: {
  item: WorkspaceCommit;
  lane: GraphRow;
  head: boolean;
  visibleWidth: number;
  highlight?: ReadonlySet<string>|undefined;
  firstParent?:boolean;
}) {
  const { input: inputSwimlanes, output: outputSwimlanes, at: circleIndex, color: circleColor } = lane;
  const inputIndex = inputSwimlanes.findIndex((node) => node.id === historyItem.hash);
  const intersects = (left: number, right: number, extent = 0.5): boolean => right + extent >= 0 && left - extent <= visibleWidth;

  const paths: { d: string; color: string; id:string }[] = [];
  let outputSwimlaneIndex = 0;

  for (let index = 0; index < inputSwimlanes.length; index += 1) {
    const color = inputSwimlanes[index]!.color;
    if (inputSwimlanes[index]!.id === historyItem.hash) {
      if (
        index !== circleIndex &&
        intersects(SWIMLANE_WIDTH * Math.min(index, circleIndex + 1), SWIMLANE_WIDTH * (index + 1), SWIMLANE_WIDTH + 0.5)
      ) {
        paths.push({
          color,id:inputSwimlanes[index]!.id,
          d: [
            `M ${SWIMLANE_WIDTH * (index + 1)} 0`,
            `A ${SWIMLANE_WIDTH} ${SWIMLANE_WIDTH} 0 0 1 ${SWIMLANE_WIDTH * index} ${SWIMLANE_NODE_Y}`,
            `H ${SWIMLANE_WIDTH * (circleIndex + 1)}`,
          ].join(' '),
        });
      } else if (index === circleIndex && historyItem.parents.length > 0) {
        outputSwimlaneIndex += 1;
      }
      continue;
    }

    if (outputSwimlaneIndex < outputSwimlanes.length && inputSwimlanes[index]!.id === outputSwimlanes[outputSwimlaneIndex]!.id) {
      if (index === outputSwimlaneIndex && intersects(SWIMLANE_WIDTH * (index + 1), SWIMLANE_WIDTH * (index + 1))) {
        paths.push({
          color,id:inputSwimlanes[index]!.id,
          d: `M ${SWIMLANE_WIDTH * (index + 1)} 0 V ${SWIMLANE_HEIGHT}`,
        });
      } else if (
        index !== outputSwimlaneIndex &&
        intersects(
          SWIMLANE_WIDTH * Math.min(index + 1, outputSwimlaneIndex + 1),
          SWIMLANE_WIDTH * Math.max(index + 1, outputSwimlaneIndex + 1),
          SWIMLANE_CURVE_RADIUS + 0.5,
        )
      ) {
        paths.push({
          color,id:inputSwimlanes[index]!.id,
          d: [
            `M ${SWIMLANE_WIDTH * (index + 1)} 0`,
            'V 6',
            `A ${SWIMLANE_CURVE_RADIUS} ${SWIMLANE_CURVE_RADIUS} 0 0 1 ${
              SWIMLANE_WIDTH * (index + 1) - SWIMLANE_CURVE_RADIUS
            } ${SWIMLANE_HEIGHT / 2}`,
            `H ${SWIMLANE_WIDTH * (outputSwimlaneIndex + 1) + SWIMLANE_CURVE_RADIUS}`,
            `A ${SWIMLANE_CURVE_RADIUS} ${SWIMLANE_CURVE_RADIUS} 0 0 0 ${
              SWIMLANE_WIDTH * (outputSwimlaneIndex + 1)
            } ${SWIMLANE_HEIGHT / 2 + SWIMLANE_CURVE_RADIUS}`,
            `V ${SWIMLANE_HEIGHT}`,
          ].join(' '),
        });
      }
      outputSwimlaneIndex += 1;
    }
  }

  const parentOutputIndices = historyItem.parents.length > 1 ? new Map<string, number>() : undefined;
  if (parentOutputIndices&&!firstParent) {
    for (let index = 0; index < outputSwimlanes.length; index += 1) {
      parentOutputIndices.set(outputSwimlanes[index]!.id, index);
    }
  }
  for (let index = 1; !firstParent&&index < historyItem.parents.length; index += 1) {
    const parentId = historyItem.parents[index]!;
    const parentOutputIndex = parentOutputIndices!.get(parentId);
    if (
      parentOutputIndex === undefined ||
      !intersects(
        SWIMLANE_WIDTH * Math.min(parentOutputIndex, circleIndex + 1),
        SWIMLANE_WIDTH * Math.max(parentOutputIndex + 1, circleIndex + 1),
        SWIMLANE_WIDTH + 0.5,
      )
    ) {
      continue;
    }
    paths.push({
      id:parentId,color: outputSwimlanes[parentOutputIndex]!.color,
      d: [
        `M ${SWIMLANE_WIDTH * parentOutputIndex} ${SWIMLANE_HEIGHT / 2}`,
        `A ${SWIMLANE_WIDTH} ${SWIMLANE_WIDTH} 0 0 1 ${SWIMLANE_WIDTH * (parentOutputIndex + 1)} ${SWIMLANE_HEIGHT}`,
        `M ${SWIMLANE_WIDTH * parentOutputIndex} ${SWIMLANE_HEIGHT / 2}`,
        `H ${SWIMLANE_WIDTH * (circleIndex + 1)}`,
      ].join(' '),
    });
  }

  const cx = SWIMLANE_WIDTH * (circleIndex + 1);
  if (inputIndex !== -1 && intersects(cx, cx)) {
    paths.push({
      id:historyItem.hash,color: inputSwimlanes[inputIndex]!.color,
      d: `M ${SWIMLANE_WIDTH * (circleIndex + 1)} 0 V ${SWIMLANE_HEIGHT / 2}`,
    });
  }
  if (historyItem.parents.length > 0 && intersects(cx, cx)) {
    paths.push({
      id:historyItem.parents[0]!,color: circleColor,
      d: `M ${SWIMLANE_WIDTH * (circleIndex + 1)} ${SWIMLANE_HEIGHT / 2} V ${SWIMLANE_HEIGHT}`,
    });
  }

  const cy = SWIMLANE_NODE_Y;
  const width = SWIMLANE_WIDTH * (Math.max(inputSwimlanes.length, outputSwimlanes.length, 1) + 1);
  const isMergeNode = historyItem.parents.length > 1;
  const circleExtent = head ? CIRCLE_RADIUS + 3 + CIRCLE_STROKE_WIDTH / 2 : isMergeNode ? CIRCLE_RADIUS + 1 : CIRCLE_RADIUS;
  const showCircle = intersects(cx, cx, circleExtent);

  return (
    <svg
      aria-hidden="true"
      className="shrink-0 overflow-visible"
      width={width}
      height={SWIMLANE_HEIGHT}
      viewBox={`0 0 ${width} ${SWIMLANE_HEIGHT}`}
    >
      {paths.map((path) => (
        <g key={path.d} opacity={highlight&&!highlight.has(path.id)?0.2:1}><GraphPath d={path.d} color={path.color} strokeWidth={highlight?.has(path.id)?2:1}/></g>
      ))}
      {showCircle && head && (
        <>
          <circle
            cx={cx}
            cy={cy}
            r={CIRCLE_RADIUS + 3}
            fill={graphColor(circleColor)}
            stroke="var(--background)"
            strokeWidth={CIRCLE_STROKE_WIDTH}
          />
          <circle cx={cx} cy={cy} r={CIRCLE_STROKE_WIDTH} fill="var(--background)" />
        </>
      )}
      {showCircle && !head && isMergeNode && (
        <>
          <circle cx={cx} cy={cy} r={CIRCLE_RADIUS + 1} fill={graphColor(circleColor)} />
          <circle cx={cx} cy={cy} r={CIRCLE_RADIUS - 1.5} fill="var(--background)" />
        </>
      )}
      {showCircle && !head && !isMergeNode && <circle cx={cx} cy={cy} r={CIRCLE_RADIUS} fill={graphColor(circleColor)} />}
    </svg>
  );
}
