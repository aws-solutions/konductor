// SPDX-License-Identifier: Apache-2.0

/**
 * What a person answers a waiting gate, as `POST /api/runs/{id}/stages/{stage}/answer` takes it: a review takes a
 * decision and a note when the stage declares a note path, and an input takes one text for each question.
 */
export type GateAnswer =
  | { readonly decision: 'approve' | 'reject'; readonly note?: string }
  | { readonly answers: Readonly<Record<string, string>> };

/**
 * Answers a waiting gate. It resolves once the owner of the run has taken the answer, and rejects with the server's
 * `ApiError` on any refusal (400 `bad_request`, 403 `not_this_server`, 409 `not_waiting`, 413 `too_large`, 422
 * `bad_answer`), and when its signal aborts. A POST that gets no answer rejects with status 0: the answer may have been
 * taken, so the page reads the run again before it asks twice.
 */
export type AnswerStage = (
  runId: string,
  stage: string,
  answer: GateAnswer,
  signal: AbortSignal,
) => Promise<void>;
