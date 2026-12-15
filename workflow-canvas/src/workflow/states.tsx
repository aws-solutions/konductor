// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import type { DiagnosticView } from '../api/types';
import { MessageText } from '../workflow/MessageText';

/** Shown while the session opens and the workflow loads. */
export function LoadingState() {
  return (
    <div role="status">
      <StatusIndicator type="loading">Loading the recipe</StatusIndicator>
    </div>
  );
}

/** Shown when the workflow could not be loaded. */
export function ErrorState({ message }: { message: string }) {
  return (
    <div role="alert">
      <Alert type="error" header="The recipe did not load">
        <MessageText text={message} />
      </Alert>
    </div>
  );
}

/** Shown where a recipe is drawn, while the server has no recipe open. */
export function NothingOpenState() {
  return (
    <Box textAlign="center" color="text-status-inactive" padding="l">
      <b>No recipe is open</b>
      <Box variant="p" color="inherit">
        Start one, or open one of yours, from the Canvas place.
      </Box>
    </Box>
  );
}

/** Shown when there is nothing to draw: no file yet, or a file with errors. */
export function EmptyState({
  hasFile,
  diagnostics,
}: {
  hasFile: boolean;
  diagnostics: readonly DiagnosticView[];
}) {
  return (
    <Box textAlign="center" color="text-status-inactive" padding="l">
      <b>Nothing to draw</b>
      <Box variant="p" color="inherit">
        {hasFile
          ? 'The recipe file has errors, so it cannot be drawn.'
          : 'The recipe has no file yet.'}
      </Box>
      {diagnostics.length > 0 && (
        <ul aria-label="Problems in the recipe file">
          {/* The server may repeat an identical diagnostic, so the position
              is part of the key. The list never reorders. */}
          {diagnostics.map(({ line, message }, index) => (
            <li key={`${index}:${line ?? ''}:${message}`}>
              {line !== undefined && `Line ${line}: `}
              <MessageText text={message} />
            </li>
          ))}
        </ul>
      )}
    </Box>
  );
}
