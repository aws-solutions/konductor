// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `judge` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js judge --run DIR [--judges a,b] [--mode rubric,pairwise] [--baseline vanilla|ARM]
       [--concurrency N] [--budget-credits X] [--judge-cmd CMD] [--max-file-chars N] [--max-bundle-chars N]
       [--redact-file FILE] [--judge-timeout-sec N] [--bench-dir DIR] [--allow-small-panel] [--kiro-bin PATH]
       [--isolate auto|unshare|sandbox-exec|none] [--hide DIR,DIR] [--auth-db FILE] [--extra-tasks DIR,DIR] [--profile quick|detailed]
       [--judge-backend kiro|opencode|panel] [--budget-usd X | --cap-usd X --cap-credits N [--kiro-sha HEX]] [--aws-creds-file FILE | --aws-export-profile NAME] [--aws-profile bench] [--aws-region us-east-1] [--opencode-bin PATH] [--rg-bin PATH] [--cache DIR]
       [--criteria-pack quality] [--pack-reason] [--no-cache] [--plan] [--quote-match lenient|strict] [--rescore-quotes] [--reask-unquoted] [--judge-view bundle|read]
       (--judge-view picks how the judge sees every run of the pass and wins over a task's judgeView; bundle, the default, pastes one block of text;
       read gives the judge a copy of the deliverables to read with read-only tools, opencode backend under OS isolation only. See bench/docs/reference.md)
       (--aws-export-profile NAME takes the opencode backend's credentials from aws configure export-credentials --profile NAME instead of a file and asks again when fewer than
       15 minutes remain; a refresh that brings no later expiry is asked again a minute later, and only expired credentials with nothing newer stop the pass. Values are never logged.
       On either source, 3 calls in a row that fail on their credentials stop the pass: the remaining calls are recorded as skipped and the command exits 3)
       (--criteria-pack quality runs only the quality-dimensions pass over the finished runs and writes judgments-quality.json beside judgments.json; judgments.json is not read or changed.
       Criteria that do not apply to a run are skipped and reported as n/a. The pack pass always matches evidence quotes strictly and refuses --quote-match. See bench/docs/quality-pack.md)
       (--no-cache, with --criteria-pack, serves no earlier verdict and stores none: every call is live and a new conversation)
       (--quote-match picks the evidence-quote rule that the older fields of judgments.json carry: lenient, the default, or strict; reports score with paraphrase, rebuilt from the outputs, unless the scoring file names another rule. Both rules are applied to every criterion and both
       verdicts are recorded (verdictStrict, verdictLenient, quoteFound), so a report shows either without rescoring. The lenient rule compares words only, accepts quotes joined from
       fragments of 20 or more letters in order and a verbatim quoted span of 40 or more letters, and rejects a quote with 20 or more unsupported letters. Strict needs every segment
       between ellipses in the output, in order. A scoring file picks the rule a report uses: "quotes": "strict" (profiles/scoring-strict-quotes.json), "lenient", "paraphrase" (profiles/scoring-paraphrase.json: lenient, or a restatement whose figures and most words are in the output, rebuilt from the saved outputs), or "paraphrase-guarded" (profiles/scoring-paraphrase-guarded.json: paraphrase, but a figure the output lacks or a copy of the rubric text is refused))
       (--reask-unquoted asks a judge once more, naming the criteria, when a pass or partial gives evidence the quote rule cannot find in the output,
       and scores evidence that is the criterion's own text as fail instead of one level down; off by default, at most one extra call per rubric unit)
       (--rescore-quotes matches the stored evidence quotes of --run again with no model call, for judgments made before both views were recorded, and writes judgments-lenient.json beside
       judgments.json (judgments.json is untouched), then prints the share of verdicts downgraded per judge before and after and the mean rubric per arm. With --quote-match strict it only
       checks that the strict rule reproduces the stored values. Reports build the lenient view of old judgments in memory and no longer read that file)
       (--plan works in every mode: it prints the backend, the panel, the call count per mode, the calls the cache already holds and an estimated spend, calls no model and writes nothing.
       A real pass prints the backend and the panel before its first call)
       (--judge-backend opencode asks the panel through opencode run on Amazon Bedrock (tools off, a one-line system prompt, temperature 0 where the model takes one)
       instead of kiro-cli. It needs --aws-creds-file, costs USD (--budget-usd, not --budget-credits) and cannot be combined with --judge-cmd. Panel ids stay the same
       (gpt-5.6-luna, deepseek-3.2, glm-5, qwen3-coder-next, minimax-m2.5, amazon-ergo) and are mapped to Bedrock ids. One results directory keeps one backend; kiro is the default.
       --judge-backend panel is the one mix: each judge goes to its own backend from judge/calibrated-panel.json, the opencode judges capped by --cap-usd, the kiro-cli
       judges by --cap-credits (pinned kiro-cli 3.7.0, reserve then settle); a missing cap refuses before any call)
       (--mode takes rubric, pairwise, graded. graded asks for a 1 to 5 grade of each response in both answer orders and reports where the preference flipped
       with position. --profile detailed makes rubric,pairwise,graded the default modes. Every call is a line in credit-ledger.jsonl)`;
