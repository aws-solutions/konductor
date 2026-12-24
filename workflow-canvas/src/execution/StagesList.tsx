// SPDX-License-Identifier: Apache-2.0
import { AgentGlyph, agentKindLabel } from '../canvas/agent-icon';
import { agentColor } from '../canvas/agent-badge';
import type { StageRow } from './core/stage-rows';
import './stages-list.css';

/** What one row shows, whichever element carries it. */
function RowCopy({ row }: { row: StageRow }) {
  return (
    <>
      <span
        className="wf-stages-icon"
        data-color={agentColor(row.agent)}
        title={`${agentKindLabel(row.agent)}: ${row.agent}`}
        aria-hidden="true"
      >
        <AgentGlyph agent={row.agent} />
      </span>
      <span className="wf-stages-copy">
        <span className="wf-stages-head">
          <b className="wf-stages-name">{row.name}</b>
          <span className="wf-stages-word">{row.word}</span>
          {/* The same words as the ribbon on the stage's card, so the list
              and the drawing read as one thing. */}
          {row.waiting && (
            <span className="wf-stages-waiting">
              {row.pill ?? 'waiting for you'}
            </span>
          )}
        </span>
        <span className="wf-stages-latest" title={row.latest}>
          {row.latest}
        </span>
      </span>
      <span className="wf-stages-elapsed">{row.elapsed ?? ''}</span>
    </>
  );
}

/**
 * Every stage of the recipe as a row: its kind icon, its name, where it is,
 * the latest line of its output while it works, and how long it worked. The
 * stage that is waiting for the person is the first row and is outlined,
 * which is the same mark its card carries in the drawing.
 *
 * With `onPick` a row picks that stage, as clicking its card does, so a
 * person can reach any stage without hunting for its card in a long drawing.
 * Each row is then a button and the keyboard reaches them in the order they
 * are shown.
 *
 * Without it there is no run to open a panel on, so the rows are plain items:
 * a screen reader still reads every one of them, and the keyboard is not sent
 * through a stage's worth of controls that do nothing. The waiting row is the
 * exception, because `onAttention` gives it the same thing to open that the
 * notice's button opens.
 */
export function StagesList({
  rows,
  picked,
  onPick,
  onAttention,
  label,
}: {
  /** The rows, from `stageRows`, already in the order they are shown. */
  rows: readonly StageRow[];
  /** The stage whose panel is open, which the list marks as current. */
  picked: string | undefined;
  /** Takes the name of the stage whose row was pressed, where one can be. */
  onPick?: (name: string) => void;
  /**
   * Opens what the waiting stage is waiting for, as the notice's button
   * does. It makes that one row pressable in a list that picks nothing.
   */
  onAttention?: () => void;
  /** What a screen reader calls the list. */
  label: string;
}) {
  if (rows.length === 0) {
    return <p className="wf-stage-note">This recipe has no stages.</p>;
  }
  return (
    <ul className="wf-stages-list" aria-label={label} data-testid="stages-list">
      {rows.map((row) => {
        const press = onPick
          ? () => onPick(row.name)
          : row.waiting && onAttention
            ? onAttention
            : undefined;
        const marks = {
          'data-state': row.state,
          'data-waiting': row.waiting ? 'true' : undefined,
          'data-testid': `stages-row-${row.name}`,
        };
        return (
          <li key={row.name}>
            {press ? (
              <button
                type="button"
                className="wf-stages-row"
                {...marks}
                aria-current={row.name === picked ? 'true' : undefined}
                onClick={press}
              >
                <RowCopy row={row} />
              </button>
            ) : (
              <div className="wf-stages-row" {...marks} data-quiet="true">
                <RowCopy row={row} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
