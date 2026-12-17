// SPDX-License-Identifier: Apache-2.0

/** An agent that a stage can name, with a line that says what it is for. */
export interface KnownAgent {
  id: string;
  summary: string;
}

/**
 * The specialists that Konductor ships. The Designer offers them while
 * `listAgents` loads, or when it fails.
 */
export const KNOWN_AGENTS: readonly KnownAgent[] = [
  { id: 'k-architect', summary: 'System designs, API specs and data models' },
  { id: 'k-browser', summary: 'Browser automation with Playwright' },
  { id: 'k-developer', summary: 'Backend and frontend code, code review' },
  { id: 'k-media-analyzer', summary: 'PDFs, images and diagrams' },
  { id: 'k-product-manager', summary: 'User stories and requirements' },
  { id: 'k-quality-assurance', summary: 'Test coverage and test strategy' },
  { id: 'k-researcher', summary: 'External docs, web and AWS documentation' },
  { id: 'k-tpm', summary: 'Program plans and status reports' },
];
