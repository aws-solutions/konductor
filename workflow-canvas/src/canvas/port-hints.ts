// SPDX-License-Identifier: Apache-2.0

/**
 * What the dots on the sides of a stage card are for. A dot is as easy to
 * miss as a tray card is, so each one says on hover what dragging it does, in
 * the same shape of words as the hint of the tray.
 */
export const DATA_OUT_HINT =
  'Drag onto a later stage, or use Link output to...';

/** What the dot an output arrives at is for. */
export const DATA_IN_HINT = 'Drop an output here to give it to this stage';

/** The one line that says what to do with a card of the components tray. */
export const DRAG_HINT = 'Drag onto the drawing, or press Enter';

/** What dragging a stage card does, which the card says on hover. */
export const STAGE_DRAG_HINT =
  'Drag to another place in the order, or use Move up and Move down';

/**
 * What the run-order dots do on a drawing whose order can be changed. Run
 * order is the order of the stages, so joining two cards moves a stage in
 * that list rather than drawing anything of its own.
 */
export const RUN_AFTER_HINT =
  'Drag onto another card to run that stage right after this one';

/** What deleting the picked stage card takes, which the keyboard says. */
export const STAGE_DELETE_HINT =
  'Press Delete to delete the stage; Undo brings it back.';

/**
 * What Delete does on a picked arrow, which the keyboard says. A data link is
 * taken out; a run-order arrow holds nothing of its own, so its stage moves.
 */
export const ARROW_DELETE_HINT =
  'Delete removes a picked data link, or moves the stage a picked run-order arrow points at to the end. Undo brings either back.';
