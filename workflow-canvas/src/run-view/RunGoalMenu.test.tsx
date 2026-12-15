// SPDX-License-Identifier: Apache-2.0
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RunGoalMenu } from './RunGoalMenu';

function menu(running: boolean, openOnShow: boolean) {
  return (
    <RunGoalMenu
      goal="Plan it"
      params={[]}
      ofThisRun
      joinedRun={undefined}
      touched={false}
      canStart
      disabledReason={undefined}
      running={running}
      stopServed
      stopState={{ kind: 'idle' }}
      onGoal={vi.fn()}
      onParam={vi.fn()}
      onStart={vi.fn()}
      onStop={vi.fn()}
      openOnShow={openOnShow}
      onShown={vi.fn()}
    />
  );
}

describe('RunGoalMenu, drawn to open on show', () => {
  it('stays shut when the run that held Stop run ends', () => {
    const { rerender } = render(menu(true, true));

    rerender(menu(false, false));

    expect(screen.queryByTestId('run-goal-panel')).toBeNull();
  });
});
