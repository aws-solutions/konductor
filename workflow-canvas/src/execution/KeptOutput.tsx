// SPDX-License-Identifier: Apache-2.0
import { useId } from 'react';
import { keptKindLabel, type KeptOutput as Kept } from './core/stage-output';
import './harness-output.css';

const NONE = 'This stage kept no output.';
const READING = 'Reading the output this stage kept.';
const FAILED = 'The output this stage kept could not be read.';

/**
 * The output a stage kept once its session ended: its final message, the
 * tail of its error output and the harness notes, each under a small label,
 * as plain text. A kind this page does not know shows with no label. Every
 * state says itself in a quiet note and none is announced, since the run's
 * own state is announced elsewhere on the page.
 */
export function KeptOutput({
  output,
  stage,
}: {
  output: Kept;
  /** The name of the stage, for the name of the box. */
  stage: string;
}) {
  const title = useId();
  return (
    <section
      className="wf-harness"
      aria-labelledby={title}
      data-testid="run-kept-output"
    >
      <div className="wf-harness-head">
        <h3 className="wf-harness-title" id={title}>
          Kept output
        </h3>
      </div>
      {output.kind === 'kept' ? (
        // The box scrolls, so it takes the keyboard and has a name.
        <div
          className="wf-kept-box"
          role="region"
          aria-label={`Kept output of ${stage}`}
          tabIndex={0}
        >
          {output.blocks.map((block, at) => {
            const label = keptKindLabel(block.kind);
            return (
              <div
                className="wf-kept-block"
                key={at}
                data-kind={block.kind}
                data-testid="run-kept-block"
              >
                {label !== undefined && (
                  <p className="wf-kept-label">{label}</p>
                )}
                <pre className="wf-kept-text">{block.text}</pre>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="wf-harness-note" data-testid="run-kept-note">
          {output.kind === 'none'
            ? NONE
            : output.kind === 'reading'
              ? READING
              : `${FAILED} ${output.message}`}
        </p>
      )}
    </section>
  );
}
