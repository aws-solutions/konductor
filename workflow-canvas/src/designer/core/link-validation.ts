// SPDX-License-Identifier: Apache-2.0
import type { Draft, DraftStage } from './draft';
import { outputNameError } from './outputs-text';

const STAGE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const RESERVED_STAGE_NAMES = new Set(['start', 'end', 'run', 'halt']);

export const PATH_ERROR =
  'Use a relative path inside the project, with / between its parts.';

export function pathValueError(path: string): string | undefined {
  if (
    path === '' ||
    path.startsWith('/') ||
    /^[A-Za-z]:/.test(path) ||
    path.includes('\\') ||
    /[\u0000-\u001F\u007F-\u009F]/.test(path) ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..')
  ) {
    return PATH_ERROR;
  }
  return undefined;
}

/**
 * Whether the stage holds the name: as its own name, or as the old name its
 * references still wait under.
 */
export function holdsName(stage: DraftStage, name: string): boolean {
  return stage.name === name || stage.refName === name;
}

/** Why a name can never scope a prompt reference, whatever other stages hold. */
export function referenceNameError(name: string): string | undefined {
  if (!STAGE_NAME.test(name)) {
    return 'Fix the source stage name before linking its output.';
  }
  if (RESERVED_STAGE_NAMES.has(name)) {
    return 'A reserved stage name cannot be used in an output link.';
  }
  return undefined;
}

/** Why a stage name cannot become the scope of a prompt reference. */
export function linkSourceNameError(
  draft: Draft,
  sourceId: string,
): string | undefined {
  const source = draft.stages.find(({ id }) => id === sourceId);
  if (!source) return 'The source stage no longer exists.';
  const nameError = referenceNameError(source.name);
  if (nameError) return nameError;
  const holders = draft.stages.filter(
    (other) => other !== source && holdsName(other, source.name),
  );
  if (holders.some(({ name }) => name === source.name)) {
    return 'Stage names must be unique before linking an output.';
  }
  if (holders.length > 0) {
    return "Another stage's references still wait under this name.";
  }
  return undefined;
}

/** Why output values cannot be used in a prompt reference. */
export function outputLinkValueError(
  name: string,
  path: string,
): string | undefined {
  return outputNameError(name) ?? pathValueError(path);
}

/** Why one existing output cannot be referenced from a prompt. */
export function declaredOutputLinkError(
  draft: Draft,
  sourceId: string,
  outputName: string,
): string | undefined {
  const source = draft.stages.find(({ id }) => id === sourceId);
  const output = source?.outputs?.find(({ name }) => name === outputName);
  if (!output) return 'The selected output no longer exists.';
  return outputLinkValueError(output.name, output.path);
}
