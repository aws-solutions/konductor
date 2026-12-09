// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';

/**
 * Tells a person to trust a recipe the page has just written before running
 * it. With `onDismiss`, the note can be closed.
 */
export function TrustNote({
  name,
  onDismiss,
}: {
  name: string;
  onDismiss?: () => void;
}) {
  return (
    // The command says "flow", not "recipe", so the one sentence that joins
    // the two words goes wherever the page hands a command over.
    <Alert
      type="info"
      header="Trust it before the first run"
      dismissible={onDismiss !== undefined}
      dismissAriaLabel="Dismiss the trust note"
      onDismiss={onDismiss}
    >
      A new recipe starts untrusted. Run{' '}
      <Box variant="code" display="inline">
        {`konductor flow trust ${name}`}
      </Box>{' '}
      in a terminal before you run it. A recipe is a workflow file, which is the
      word the command line uses for one.
    </Alert>
  );
}
