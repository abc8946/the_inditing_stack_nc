import type { FormalView } from "../../../projection/formalView";
import {
  packCandidateSlots,
  type CandidatePackItem,
  type CandidatePackMeasurement,
  type PackedCandidateSlot,
} from "../../../projection/candidatePack";

const WORD_FONT = '15px "Cascadia Mono", "Consolas", "Microsoft YaHei", monospace';
const INDEX_FONT = '12px "Cascadia Mono", "Consolas", "Microsoft YaHei", monospace';
const BADGE_WIDTH = 16;
const INDEX_GAP = 2;
/** Flex gap (2px) plus the badge's own left margin (2px). */
const BADGE_GAP = 4;
const SLOTS = 4;

interface MeasureContext {
  measureText(text: string): number;
}

function createTextMeasurer(font: string): MeasureContext | null {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) {
    return null;
  }
  context.font = font;
  return {
    measureText(text: string): number {
      return context.measureText(text).width;
    },
  };
}

function classNames(...names: Array<string | false | null | undefined>): string {
  return names.filter(Boolean).join(" ");
}

export class CandidateQueueView {
  private readonly wordMeasurer = createTextMeasurer(WORD_FONT);
  private readonly indexMeasurer = createTextMeasurer(INDEX_FONT);

  constructor(private readonly root: HTMLElement) {}

  render(view: FormalView): void {
    this.root.replaceChildren();
    if (view.queue.length === 0) {
      return;
    }

    const measurement = this.measurement();
    const wrap = document.createElement("div");
    wrap.className = "queue-table-wrap";

    const table = document.createElement("table");
    table.className = "queue-table";
    table.setAttribute("aria-label", "候选队列");

    const colgroup = document.createElement("colgroup");
    const labelCol = document.createElement("col");
    labelCol.className = "label-col";
    colgroup.append(labelCol);
    for (let index = 0; index < SLOTS; index += 1) {
      const col = document.createElement("col");
      col.className = "cand-col";
      colgroup.append(col);
    }
    table.append(colgroup);

    const tbody = document.createElement("tbody");
    for (const row of view.queue) {
      const showDefaultBadge =
        row.slot === "A" &&
        row.match.item.kind === "alias" &&
        view.state.aliasDefault !== null;
      const items: CandidatePackItem[] = row.candidates.map((text, index) => ({
        text,
        indexLabel: String(index + 1),
        badge:
          showDefaultBadge && text === view.state.aliasDefault ? "D" : undefined,
      }));
      const cells = packCandidateSlots(items, measurement, SLOTS);
      tbody.append(
        this.createRow(row.slot, row.match.id, items, cells, row.selectedTargetIndex),
      );
    }
    table.append(tbody);
    wrap.append(table);
    this.root.append(wrap);
  }

  private measurement(): CandidatePackMeasurement {
    const wordMeasurer = this.wordMeasurer;
    const indexMeasurer = this.indexMeasurer;
    const spaceWidth = wordMeasurer?.measureText("0") ?? 7.5;
    const indexWidth = indexMeasurer?.measureText("0") ?? 6;
    return {
      columnWidth: spaceWidth * 12,
      horizontalPadding: spaceWidth * 2,
      indexGap: INDEX_GAP,
      badgeGap: BADGE_GAP,
      slack: 2,
      measureText(text, kind): number {
        if (kind === "word") {
          return wordMeasurer?.measureText(text) ?? text.length * spaceWidth;
        }
        if (kind === "index") {
          return indexMeasurer?.measureText(text) ?? text.length * indexWidth;
        }
        return BADGE_WIDTH;
      },
    };
  }

  private createRow(
    slot: "A" | "B" | "C",
    matchId: string,
    items: readonly CandidatePackItem[],
    cells: readonly PackedCandidateSlot[],
    selectedTargetIndex: number | null,
  ): HTMLTableRowElement {
    const row = document.createElement("tr");
    row.dataset.slot = slot;

    const label = document.createElement("th");
    label.scope = "row";
    label.className = classNames(
      "queue-label",
      slot === "A" ? "current" : slot === "B" ? "next" : "third",
    );
    label.textContent = slot;
    row.append(label);

    for (const cell of cells) {
      const td = document.createElement("td");
      if (cell.candidateIndex === null) {
        td.className = "cand-cell empty";
        td.colSpan = cell.span;
        const empty = document.createElement("div");
        empty.className = "cand empty";
        empty.textContent = "空";
        td.append(empty);
        row.append(td);
        continue;
      }

      const candidate = items[cell.candidateIndex];
      if (!candidate) {
        continue;
      }
      td.className = "cand-cell";
      td.colSpan = cell.span;
      td.dataset.candidateIndex = String(cell.candidateIndex);

      const candidateElement = document.createElement("div");
      candidateElement.className = classNames(
        "cand",
        selectedTargetIndex === cell.candidateIndex ? "selected" : null,
      );
      candidateElement.dataset.matchId = matchId;
      candidateElement.dataset.targetIndex = String(cell.candidateIndex);

      const index = document.createElement("span");
      index.className = "idx";
      index.textContent = candidate.indexLabel;

      const word = document.createElement("span");
      word.className = "word";
      word.textContent = candidate.text;

      candidateElement.append(index, word);
      if (candidate.badge) {
        const badge = document.createElement("span");
        badge.className = "d-badge";
        badge.textContent = candidate.badge;
        badge.title = "当前全局别名默认";
        candidateElement.append(badge);
      }
      td.append(candidateElement);
      row.append(td);
    }

    return row;
  }
}
