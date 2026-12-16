// SPDX-License-Identifier: Apache-2.0
import type { TrustHint, WorkflowDocument } from '../api/types';

/**
 * The trust hint of a document, but only while it still describes the saved
 * bytes: the hint was read for one `hash`, and a save that changes the bytes
 * gives the document another. After that the page does not know, and a page
 * that does not know opens no early dialog. A server that sent no hint, a
 * document with no file and a hint read for other bytes all give `undefined`.
 * It compares file bytes only: a prompt or agent file that changed is not
 * seen here, and the server decides again at the start.
 */
export function currentTrustHint(
  document: Pick<WorkflowDocument, 'hash' | 'trust'> | undefined,
): TrustHint | undefined {
  const hint = document?.trust;
  return hint !== undefined &&
    hint.hash !== null &&
    hint.hash === document?.hash
    ? hint
    : undefined;
}

/**
 * Whether Run should open the trust dialog at once: the recipe is known not to
 * be trusted and `flow view` can ask about it, so the question is about to
 * appear in its terminal. With `canAsk` false the server answers at once and
 * its own refusal opens the dialog, so there is nothing to wait for.
 */
export function expectsTerminalQuestion(hint: TrustHint | undefined): boolean {
  return hint !== undefined && !hint.trusted && hint.canAsk;
}
