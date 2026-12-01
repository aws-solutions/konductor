// SPDX-License-Identifier: Apache-2.0
import { createContext } from 'react';

/**
 * Whether the cards of the drawing can be dragged to another place in the run
 * order. A card reads it from here rather than from its own data: the order
 * is the drawing's to change, not a property of one stage.
 */
export const ReorderContext = createContext(false);
