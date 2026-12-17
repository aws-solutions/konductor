// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { stableBox } from '../support/stable-box';

test('stableBox waits for a moving element to come to rest', async ({
  page,
}) => {
  await page.setContent(`
    <div id="node" style="position:absolute;left:10px;top:10px;width:20px;height:20px"></div>
    <script>
      const node = document.getElementById('node');
      setTimeout(() => { node.style.left = '100px'; node.style.top = '200px'; }, 150);
    </script>`);
  const box = await stableBox(page.locator('#node'));
  expect(box).toMatchObject({ x: 100, y: 200 });
});

test('stableBox throws, naming the element, when it never holds still', async ({
  page,
}) => {
  await page.setContent(`
    <div id="node" style="position:absolute;left:0;top:0;width:20px;height:20px"></div>
    <script>
      const node = document.getElementById('node');
      let left = 0;
      setInterval(() => { left += 5; node.style.left = left + 'px'; }, 20);
    </script>`);
  await expect(stableBox(page.locator('#node'), 1500)).rejects.toThrow(
    /#node.*did not hold still for 300 ms within 1500 ms/,
  );
});
