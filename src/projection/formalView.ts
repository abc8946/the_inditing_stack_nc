import type {
  CandidateQueueRow,
  Gap,
  MarkerInfo,
  SessionState,
  TextRange,
  Token,
  InputStackSession,
} from "../kernel";

/**
 * Serializable snapshot consumed by the formal UI. It contains only kernel
 * facts plus display ranges; the UI never derives scan or fence rules itself.
 */
export interface FormalView {
  revision: number;
  state: SessionState;
  tokens: Token[];
  gaps: Gap[];
  markers: MarkerInfo[];
  /** A is the current focus; B/C are earlier hits, newest first. */
  queue: CandidateQueueRow[];
  /** V12 alias-only candidate queue (ordinary entries are anchors, not candidates). */
  aliasQueue?: CandidateQueueRow[];
  /** Range painted by the fence/window background. */
  fenceRange: TextRange | null;
  /** Characters inside the active processing window marked for overwrite. */
  oldDraftRanges: TextRange[];
  cursorInFence: boolean;
}

/**
 * Build a snapshot by calling public kernel getters only. This function is
 * pure with respect to business state and safe to use in the host or browser.
 */
export function createFormalView(
  session: InputStackSession,
  revision = 0,
): FormalView {
  const state = session.getState();
  const tokenized = session.getTokens();
  return {
    revision,
    state,
    tokens: tokenized.tokens,
    gaps: tokenized.gaps,
    markers: tokenized.markers,
    queue: session.getCandidateQueue(),
    fenceRange: session.getFenceDisplayRange(),
    oldDraftRanges:
      state.window?.oldDraftRanges.map((range) => ({ ...range })) ?? [],
    cursorInFence: session.getCursorInFence(),
  };
}
