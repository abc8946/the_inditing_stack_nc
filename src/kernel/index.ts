export { InputStackSession } from "./session";
export {
  EventDispatcher,
  handled,
  handoff,
  unhandled,
} from "./eventDispatcher";
export type {
  DispatchOutcome,
  DispatchReport,
  DispatchResult,
  DispatchTraceEntry,
  DispatchTraceStatus,
  EventDispatcherOptions,
  EventHandler,
  HandlerId,
} from "./eventDispatcher";
export { parseReplacementConfig, ReplacementConfigError, defaultConfigText, parsePinyinSequence } from "./config";
export { StateRuntime } from "./stateRuntime";
export type {
  AdoptTextRejection,
  AdoptTextResult,
  ContainerKind,
  ElementFocus,
  EntryCause,
  ExitCause,
  FallEAction,
  FenceLifecycle,
  RunMode,
  RuntimeSettings,
  StateContainer,
  StateContainerOps,
  StateElement,
  StateElementKind,
  StateEvent,
  StateRuntimeOptions,
  StateUnit,
} from "./stateRuntime";
export { buildPinyinStream, normalizePinyinSyllable } from "./pinyin";
export { scanPinyin, ReplacementIndex } from "./scanner";
export { tokenizeText } from "./tokenizer";
export {
  advanceGraphemes,
  graphemeBoundaries,
  graphemeRanges,
  isGraphemeBoundary,
  nextGraphemeBoundary,
  previousGraphemeBoundary,
  snapToGraphemeBoundary,
} from "./graphemes";
export { findMarkers } from "./markers";
export type {
  AliasItemInfo,
  BackspaceSuite,
  BubbleEntryInfo,
  BubblePlacement,
  CandidateQueueRow,
  CommitResult,
  EditMode,
  ErrorMode,
  EnterResult,
  FenceInfo,
  FocusCandidateInfo,
  Gap,
  HighMissWindowInfo,
  HighMissWindowY1Info,
  MarkerInfo,
  PinyinChar,
  ReplacementConfig,
  ReplacementItem,
  ReplacementKind,
  ReplacementMatch,
  SessionOptions,
  SessionState,
  TextRange,
  Token,
} from "./types";
