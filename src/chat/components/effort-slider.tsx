import { useRef, useState } from 'react';
import { cn } from '@/lib/class-names';
import type { SessionOptionSelectChoice } from '@/chat/types';

/** `label` is the compact text beside the track; `name`, when given, is what assistive tech announces. */
export type EffortStop = { value: string; label: string; name?: string | undefined };

type EffortSliderProps = {
  /** Levels weakest first; empty draws the disabled track. */
  stops: readonly EffortStop[];
  value: string | undefined;
  onValueChange: (value: string) => void;
  ariaLabel: string;
  /** Shown as the level when there are no stops. */
  emptyReason?: string | undefined;
  /** The level column fits the widest of these, so the track starts at one place for every agent and level. */
  labelSizers: readonly string[];
  /** Announced when the value is not one of the stops (unknown yet, or set elsewhere). */
  unsetLabel?: string | undefined;
  /** Shown as the level, and announced unless `unsetLabel` says otherwise, when the value is no stop. */
  unsetText?: string | undefined;
  disabled?: boolean | undefined;
  /** A mode that overrides the level (Ultracode) is on: the level shows but reads as inactive. */
  dimmed?: boolean | undefined;
  /** A write is in flight: input waits, and the picked stop holds so the thumb does not jump back. */
  busy?: boolean | undefined;
  className?: string | undefined;
};

/** Why 22px: the thumb's width; the first and last stops sit under its centre at each end. */
const THUMB_PX = 22;
const KEY_STEPS: Readonly<Record<string, number>> = {
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1,
};

// Thumb and fill glide on the compositor, so a busy main thread (a level being applied) cannot stall them.
const GLIDE =
  'pointer-events-none absolute inset-y-0 left-0 w-[calc(100%-22px)] transition-transform duration-180 ease-[cubic-bezier(.22,.8,.3,1)] group-data-[dragging]/effort:transition-none motion-reduce:transition-none';

const along = (fraction: number, inset: number): string =>
  `calc(${inset}px + ${fraction} * (100% - ${THUMB_PX}px))`;

export function EffortSlider({
  stops,
  value,
  onValueChange,
  ariaLabel,
  emptyReason,
  labelSizers,
  unsetLabel,
  unsetText,
  disabled,
  dimmed,
  busy,
  className,
}: EffortSliderProps) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{
    pointerId: number;
    value: string | undefined;
    x: number;
    moved: boolean;
    f: number;
    stopsKey: string;
  } | null>(null);
  const [picked, setPicked] = useState<{ index: number; from: string | undefined } | null>(null);
  const count = stops.length;
  const stopsKey = stops.map((stop) => stop.value).join('\u0000');
  const off = disabled === true || count === 0;
  const empty = count === 0;
  const fractionOf = (index: number): number => (count <= 1 ? 0 : index / (count - 1));
  const valueIndex = stops.findIndex((stop) => stop.value === value);
  const restIndex = picked && picked.from === value && busy ? picked.index : valueIndex;
  const dragIndex = drag ? stops.findIndex((stop) => stop.value === drag.value) : -1;
  const index = dragIndex !== -1 ? dragIndex : restIndex;
  const f =
    empty || index < 0
      ? 0
      : dragIndex !== -1 && drag?.moved && drag.stopsKey === stopsKey
        ? drag.f
        : fractionOf(index);
  const current = empty || index < 0 ? undefined : stops[index];
  const unplaced = !empty && index < 0;
  const glide = { transform: `translateX(${f * 100}%)` };

  const commit = (next: number): void => {
    const stop = stops[next];
    if (!stop || (next === restIndex && stop.value === value && !dimmed)) {
      return;
    }
    setPicked({ index: next, from: value });
    onValueChange(stop.value);
  };
  const pointAt = (clientX: number): { f: number; index: number } => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width <= THUMB_PX) {
      return { f: 0, index: 0 };
    }
    const raw = (clientX - rect.left - THUMB_PX / 2) / (rect.width - THUMB_PX);
    const fraction = Math.min(1, Math.max(0, raw));
    return { f: fraction, index: Math.round(fraction * (count - 1)) };
  };

  return (
    <div className={cn('flex min-w-0 flex-1 items-center gap-2', className)}>
      <span aria-hidden className="relative grid max-w-24 shrink-0 text-xs font-medium">
        {labelSizers.map((label, sizer) => (
          <span key={sizer} className="invisible col-start-1 row-start-1 whitespace-nowrap">
            {label}
          </span>
        ))}
        <span
          className={cn(
            'col-start-1 row-start-1 truncate transition-opacity duration-180 ease-out motion-reduce:transition-none',
            labelSizers.length > 0 && 'absolute inset-0',
            off ? 'text-muted-foreground' : 'text-foreground',
            dimmed && !off && 'opacity-50',
          )}
        >
          {current?.label ?? (empty ? undefined : unsetText) ?? '—'}
        </span>
      </span>
      <div
        ref={track}
        role="slider"
        aria-label={ariaLabel}
        aria-orientation="horizontal"
        aria-disabled={off || undefined}
        aria-valuemin={empty ? undefined : 0}
        aria-valuemax={empty ? undefined : count - 1}
        aria-valuenow={empty ? undefined : Math.max(0, index)}
        aria-valuetext={
          current ? (current.name ?? current.label) : (unsetLabel ?? unsetText ?? emptyReason)
        }
        title={empty ? (unsetLabel ?? emptyReason) : undefined}
        tabIndex={off ? undefined : 0}
        data-dragging={drag?.moved || undefined}
        className={cn(
          'group/effort relative h-7 min-w-0 flex-1 touch-none select-none outline-none',
          off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
          dimmed && !off && 'opacity-50',
          'transition-opacity duration-180 ease-out motion-reduce:transition-none',
        )}
        onPointerDown={(event) => {
          if (off || busy || drag || event.button !== 0) {
            return;
          }
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch {
            // A synthetic or already-released pointer cannot be captured; the drag still works.
          }
          const at = pointAt(event.clientX);
          setDrag({
            pointerId: event.pointerId,
            x: event.clientX,
            moved: false,
            value: stops[at.index]?.value,
            f: fractionOf(at.index),
            stopsKey,
          });
        }}
        onPointerMove={(event) => {
          if (
            drag?.pointerId !== event.pointerId ||
            (!drag.moved && Math.abs(event.clientX - drag.x) < 3)
          ) {
            return;
          }
          const at = pointAt(event.clientX);
          setDrag({ ...drag, moved: true, value: stops[at.index]?.value, f: at.f, stopsKey });
        }}
        onPointerUp={(event) => {
          if (drag?.pointerId !== event.pointerId) {
            return;
          }
          setDrag(null);
          const next = stops.findIndex((stop) => stop.value === drag.value);
          if (!off && !busy && next !== -1) {
            commit(next);
          }
        }}
        onPointerCancel={(event) => {
          if (drag?.pointerId === event.pointerId) {
            setDrag(null);
          }
        }}
        onLostPointerCapture={(event) => {
          if (drag?.pointerId === event.pointerId) {
            setDrag(null);
          }
        }}
        onKeyDown={(event) => {
          if (off) {
            return;
          }
          if (
            busy &&
            (KEY_STEPS[event.key] !== undefined || event.key === 'Home' || event.key === 'End')
          ) {
            event.preventDefault();
            return;
          }
          const step = KEY_STEPS[event.key];
          const next =
            step !== undefined
              ? Math.min(count - 1, Math.max(0, restIndex + step))
              : event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? count - 1
                  : null;
          if (next === null) {
            return;
          }
          event.preventDefault();
          commit(next);
        }}
      >
        <span
          aria-hidden
          className={cn(
            'absolute inset-x-0 top-1.5 h-4 overflow-hidden rounded-full bg-primary/20 transition-colors duration-150 ease-out',
            !off && 'group-hover/effort:bg-primary/28',
            unplaced &&
              !off &&
              'outline-ring/50 outline-offset-1 group-focus-visible/effort:outline-3 group-focus-visible/effort:ring-1 group-focus-visible/effort:ring-primary/65',
          )}
        >
          <span className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
            <span className="absolute inset-y-0 right-[calc(100%-11px)] w-[1000%] rounded-full bg-primary" />
          </span>
        </span>
        {stops.map((stop, stopIndex) => (
          <span
            key={stop.value}
            aria-hidden
            data-effort-stop={stop.value}
            data-on={(!unplaced && fractionOf(stopIndex) <= f + 0.001) || undefined}
            className="absolute top-3 -ml-0.5 size-1 rounded-full bg-primary/45 transition-colors duration-180 ease-out data-[on]:bg-primary-foreground/70 motion-reduce:transition-none"
            style={{ left: along(fractionOf(stopIndex), THUMB_PX / 2) }}
          />
        ))}
        <span aria-hidden className={cn(GLIDE, unplaced && 'invisible')} style={glide}>
          <span
            data-effort-thumb=""
            className={cn(
              'absolute left-0 top-0.75 size-5.5 rounded-full bg-primary-foreground shadow-sm ring-1 ring-primary/40 outline-ring/50 outline-offset-1',
              'transition-[box-shadow,outline-color] duration-180 ease-out motion-reduce:transition-none',
              !off &&
                'group-hover/effort:shadow-md group-hover/effort:ring-primary/65 group-data-[dragging]/effort:shadow-md group-data-[dragging]/effort:ring-primary/65 group-focus-visible/effort:outline-3 group-focus-visible/effort:ring-primary/65',
            )}
          />
        </span>
      </div>
    </div>
  );
}

const EFFORT_RANK: ReadonlyMap<string, number> = new Map([
  ['none', 0],
  ['off', 0],
  ['minimal', 1],
  ['low', 2],
  ['medium', 3],
  ['high', 4],
  ['xhigh', 5],
  ['max', 6],
  ['ultra', 7],
]);

export const KNOWN_EFFORT_LEVELS: readonly string[] = [...EFFORT_RANK.keys()];

const effortRank = (value: string): number | undefined => EFFORT_RANK.get(value.toLowerCase());
const isDefaultEffort = (value: string): boolean => value.toLowerCase() === 'default';

/** Display order only: agents may report levels highest-first. Unranked entries other than
 *  `default` keep their slots; `default` is not a strength, so it is placed last. */
export function orderEffortLevels<T extends { value: string }>(choices: readonly T[]): T[] {
  const levels = choices.filter((choice) => !isDefaultEffort(choice.value));
  const ranked = levels
    .filter((choice) => effortRank(choice.value) !== undefined)
    .sort((a, b) => effortRank(a.value)! - effortRank(b.value)!);
  let next = 0;
  return [
    ...levels.map((choice) => (effortRank(choice.value) === undefined ? choice : ranked[next++]!)),
    ...choices.filter((choice) => isDefaultEffort(choice.value)),
  ];
}

export const ULTRACODE_EFFORT = 'ultracode';

const isDefaultEffortLevel = (choice: SessionOptionSelectChoice): boolean =>
  choice.value === 'default' || choice.value.toLowerCase() === 'default';

/** The slider's stops weakest first, with the agent's own default leading, and Ultracode apart. */
export function effortSliderLevels(choices: readonly SessionOptionSelectChoice[]): {
  stops: SessionOptionSelectChoice[];
  ultracode: SessionOptionSelectChoice | undefined;
} {
  const ordered = orderEffortLevels(
    choices.filter((choice) => choice.value !== ULTRACODE_EFFORT && choice.value !== 'arguments'),
  );
  return {
    stops: [
      ...ordered.filter(isDefaultEffortLevel),
      ...ordered.filter((choice) => !isDefaultEffortLevel(choice)),
    ],
    ultracode: choices.find((choice) => choice.value === ULTRACODE_EFFORT),
  };
}

/** The level Ultracode returns to when turned off: the last one picked, else the one it runs at. */
export function effortLevelUnderUltracode(
  stops: readonly SessionOptionSelectChoice[],
  remembered: string | undefined,
): string | undefined {
  const has = (value: string | undefined): value is string =>
    value !== undefined && stops.some((stop) => stop.value === value);
  if (has(remembered)) {
    return remembered;
  }
  return has('xhigh') ? 'xhigh' : stops[0]?.value;
}
