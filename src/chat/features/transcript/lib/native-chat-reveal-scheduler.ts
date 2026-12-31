// Pace streaming replies' reveal steps on the display's frames, within one share of the thread.
// Ported from Orca's native-chat-reveal-scheduler.ts.

export const NATIVE_CHAT_WHOLE_REDRAW_STEP_MS = 100

const FRAME_MS = 1000 / 60
const MIN_FRAME_MS = 1000 / 240
const MAX_FRAME_MS = 1000 / 30
const FRAME_GAP_SAMPLES = 15
const STEP_COST_SAMPLES = 3
const PARK_FRAMES = 2
const HIDDEN_STEP_MS = 100

function displayFramePeriod(gaps: readonly number[]): number {
  if (gaps.length < 3) {
    return FRAME_MS
  }
  const sorted = [...gaps].sort((a, b) => a - b)
  const quartile = sorted[Math.floor(sorted.length / 4)] ?? FRAME_MS
  return Math.min(MAX_FRAME_MS, Math.max(MIN_FRAME_MS, quartile))
}

function medianStepCost(costs: readonly number[]): number {
  const sorted = [...costs].sort((a, b) => a - b)
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
}

export function documentInputPending(): boolean {
  if (typeof navigator === 'undefined' || !('scheduling' in navigator)) {
    return false
  }
  const scheduling = (navigator as Navigator & { scheduling?: { isInputPending?: () => boolean } })
    .scheduling
  return (
    typeof scheduling === 'object' &&
    scheduling !== null &&
    typeof scheduling.isInputPending === 'function' &&
    scheduling.isInputPending() === true
  )
}

export type NativeChatTextRevealFrames = {
  now: () => number
  request: (step: () => void) => number
  cancel: (frame: number) => void
  stepCost?: (ms: number) => void
  redrawsWhole?: () => boolean
}

type RevealRow = {
  stepCosts: number[]
  redrawsWhole: boolean
  steppedAt: number
  waiting?: { id: number; step: () => void } | undefined
}

export function createNativeChatRevealScheduler(
  stepMs: number,
  busyShare = 1,
  inputPending: () => boolean = () => false,
): () => NativeChatTextRevealFrames {
  const waiting = new Set<RevealRow>()
  let lastFrame: number | undefined
  const gaps: number[] = []
  let period = FRAME_MS
  let nextId = 0
  let frame: number | undefined
  let park: ReturnType<typeof setTimeout> | undefined
  let hidden: ReturnType<typeof setTimeout> | undefined

  const spacing = (): number => {
    let cost = 0
    for (const row of waiting) {
      cost += medianStepCost(row.stepCosts)
    }
    return Math.max(stepMs, cost / busyShare)
  }
  const nextRow = (): RevealRow | undefined => {
    let next: RevealRow | undefined
    for (const row of waiting) {
      if (!next || row.steppedAt < next.steppedAt) {
        next = row
      }
    }
    return next
  }
  const fire = (row: RevealRow, at: number): void => {
    const step = row.waiting?.step
    row.waiting = undefined
    waiting.delete(row)
    row.steppedAt = Math.max(at, performance.now())
    step?.()
  }
  const schedule = (from: number): void => {
    clearTimeout(park)
    clearTimeout(hidden)
    park = undefined
    hidden = undefined
    const row = nextRow()
    if (!row) {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
        frame = undefined
      }
      lastFrame = undefined
      return
    }
    const due = row.steppedAt + spacing()
    hidden = setTimeout(() => {
      hidden = undefined
      const next = nextRow()
      if (next) {
        fire(next, performance.now())
      }
      schedule(performance.now())
    }, Math.max(0, due - from) + HIDDEN_STEP_MS)
    if (frame !== undefined) {
      return
    }
    if (due - from > (PARK_FRAMES + 1) * period) {
      lastFrame = undefined
      park = setTimeout(() => {
        park = undefined
        frame = requestAnimationFrame(onFrame)
      }, due - from - PARK_FRAMES * period)
      return
    }
    frame = requestAnimationFrame(onFrame)
  }
  const onFrame = (frameStart: number): void => {
    frame = undefined
    if (lastFrame !== undefined && frameStart - lastFrame <= 2 * MAX_FRAME_MS) {
      gaps.push(frameStart - lastFrame)
      if (gaps.length > FRAME_GAP_SAMPLES) {
        gaps.shift()
      }
      period = displayFramePeriod(gaps)
    }
    lastFrame = frameStart
    const row = nextRow()
    if (row && frameStart >= row.steppedAt + spacing() && !inputPending()) {
      fire(row, frameStart)
    }
    schedule(performance.now())
  }
  return () => {
    const row: RevealRow = { stepCosts: [], redrawsWhole: false, steppedAt: -Infinity }
    return {
      now: () => performance.now(),
      stepCost: (ms: number) => {
        row.stepCosts.push(Math.max(0, ms))
        if (row.stepCosts.length > STEP_COST_SAMPLES) {
          row.stepCosts.shift()
        }
        row.redrawsWhole ||=
          row.stepCosts.length === STEP_COST_SAMPLES &&
          medianStepCost(row.stepCosts) > NATIVE_CHAT_WHOLE_REDRAW_STEP_MS
      },
      redrawsWhole: () => row.redrawsWhole,
      request: (step: () => void) => {
        const id = ++nextId
        row.waiting = { id, step }
        waiting.add(row)
        schedule(performance.now())
        return id
      },
      cancel: (id: number) => {
        if (row.waiting?.id === id) {
          row.waiting = undefined
          waiting.delete(row)
          schedule(performance.now())
        }
      },
    }
  }
}

/** One reply's frames on a clock of its own. */
export function nativeChatRevealStepFrames(stepMs: number, busyShare = 1): NativeChatTextRevealFrames {
  return createNativeChatRevealScheduler(stepMs, busyShare)();
}
