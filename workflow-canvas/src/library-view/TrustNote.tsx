// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import SpaceBetween from '@cloudscape-design/components/space-between';

/**
 * Tells a person how to trust a recipe the page has just written before
 * running it: answer y in the flow view terminal when Run asks, or run the
 * command in a terminal in the project folder. The command has a button that
 * copies it; the page never runs it. With `onDismiss`, the note can be closed.
 */
export function TrustNote({
  name,
  onDismiss,
}: {
  name: string;
  onDismiss?: () => void;
}) {
  const command = `konductor flow trust ${name}`;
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
      <SpaceBetween size="xs">
        <Box variant="span">
          A new recipe starts untrusted. To run it, press Run and answer y in
          the flow view terminal, or run{' '}
          <Box variant="code" display="inline">
            {command}
          </Box>{' '}
          in a terminal in the project folder.
        </Box>
        <CopyToClipboard
          variant="button"
          copyButtonText="Copy"
          copyButtonAriaLabel="Copy command"
          textToCopy={command}
          copySuccessText="Command copied"
          copyErrorText="The command could not be copied. Select it and copy it yourself."
        />
        <Box variant="span">
          A recipe is a workflow file, which is the word the command line uses
          for one.
        </Box>
      </SpaceBetween>
    </Alert>
  );
}
