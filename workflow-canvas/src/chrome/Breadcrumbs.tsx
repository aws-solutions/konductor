// SPDX-License-Identifier: Apache-2.0

/**
 * The small label above the page title: Recipes, then the recipe that is
 * open. The page has no separate index, so no crumb is a link; the last one
 * is the current page. In the dark theme the whole label is drawn on the
 * page's one gradient, so its parts take their colour from the label rather
 * than setting their own.
 */
export function Breadcrumbs({ workflowName }: { workflowName?: string }) {
  return (
    <nav aria-label="Breadcrumbs" className="wf-crumbs-row">
      <ol className="wf-crumbs">
        <li>Recipes</li>
        {workflowName && (
          <>
            <li aria-hidden="true" className="wf-crumb-divider">
              /
            </li>
            <li aria-current="page">
              <b>{workflowName}</b>
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}
