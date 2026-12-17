// SPDX-License-Identifier: Apache-2.0
import { EDITING_PROJECT, MAY_SAVE } from '../../playwright.shared';
import { DesignerPage } from './designer-page';
import { test as base } from './fixtures';
import { restoreSample } from './stub-workflow';

export { expect } from './fixtures';

/**
 * `test` for specs that save to the server. The server keeps what is saved,
 * so an automatic fixture puts the sample back before each test opens the
 * page, and after it. When the tests may not save, as against a person's own
 * server, it does nothing: the specs that run there never save, and putting
 * the sample back would write over the workflow of that server.
 */
export const test = base.extend<{ sample: void; designer: DesignerPage }>({
  sample: [
    async ({ request }, use, testInfo) => {
      if (!MAY_SAVE) {
        await use();
        return;
      }
      // The server holds one workflow, so a second worker saving to it would
      // overwrite the first one's. Fail with the way out, not with a test
      // that flakes. The functional specs that use this fixture never save.
      if (
        testInfo.project.name === EDITING_PROJECT &&
        testInfo.parallelIndex !== 0
      ) {
        throw new Error(
          'The editing tests share one server, so they need one worker. Run them with --workers=1.',
        );
      }
      await restoreSample(request);
      await use();
      await restoreSample(request);
    },
    { auto: true },
  ],
  designer: async ({ canvas }, use) => {
    await canvas.expectWorkflowDrawn();
    const designer = new DesignerPage(canvas.page);
    await designer.openProperties();
    await use(designer);
  },
});
