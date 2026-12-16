import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../engine/presets';
import type { AppWorkspace } from '../engine/types';
import type { StorageAdapter } from '../storage/adapter';
import { WorkspaceProvider, useWorkspaceStore } from '../state/useWorkspaceStore';
import { ScaleModal } from './ScaleModal';

afterEach(() => {
  cleanup();
});

function createMemoryAdapter(): StorageAdapter {
  return {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
}

function ScaleSummaryProbe() {
  const { activeProfile } = useWorkspaceStore();
  return (
    <div data-testid="scale-probe">
      {activeProfile.gradingScale
        .map((t) => `${t.letter}:${t.minScore10}:${t.gpa4}`)
        .join('|')}
    </div>
  );
}

function renderScaleModal(props?: { isOpen?: boolean; onClose?: () => void }) {
  const starter = createDefaultProfile('Sinh viên test');
  const initialWorkspace: AppWorkspace = {
    schemaVersion: 1,
    activeProfileId: starter.id,
    profiles: [starter],
  };
  const onClose = props?.onClose ?? vi.fn();

  const utils = render(
    <WorkspaceProvider
      adapter={createMemoryAdapter()}
      initialWorkspace={initialWorkspace}
    >
      <ScaleSummaryProbe />
      <ScaleModal isOpen={props?.isOpen ?? true} onClose={onClose} />
    </WorkspaceProvider>,
  );

  return { ...utils, onClose };
}

describe('ScaleModal', () => {
  it('does not render dialog when closed', () => {
    renderScaleModal({ isOpen: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders active grading scale tiers and computed upper bounds', () => {
    renderScaleModal();

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Top tier 8.5 - 10.0 and lower tiers with upper bounds
    expect(within(dialog).getByText('8.5 – 10.0')).toBeInTheDocument();
    expect(within(dialog).getByText('8.0 – < 8.5')).toBeInTheDocument();
    expect(within(dialog).getByText('0.0 – < 4.0')).toBeInTheDocument();

    const minInput1 = within(dialog).getByLabelText('Ngưỡng điểm hệ 10 mức 1') as HTMLInputElement;
    const letterInput1 = within(dialog).getByLabelText('Điểm chữ mức 1') as HTMLInputElement;
    const gpaInput1 = within(dialog).getByLabelText('GPA hệ 4 mức 1') as HTMLInputElement;

    expect(minInput1.value).toBe('8.5');
    expect(letterInput1.value).toBe('A');
    expect(gpaInput1.value).toBe('4');
  });

  it('displays validation error when submitting duplicate minScore10', async () => {
    const user = userEvent.setup();
    const { onClose } = renderScaleModal();

    const secondMinInput = screen.getByLabelText('Ngưỡng điểm hệ 10 mức 2');
    await user.clear(secondMinInput);
    await user.type(secondMinInput, '8.5');

    await user.click(screen.getByRole('button', { name: 'Lưu thang điểm' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/trùng lặp/i);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('displays validation error when removing the 0.0 bottom tier', async () => {
    const user = userEvent.setup();
    const { onClose } = renderScaleModal();

    const removeBottomBtn = screen.getByRole('button', { name: 'Xóa mức điểm F' });
    await user.click(removeBottomBtn);

    await user.click(screen.getByRole('button', { name: 'Lưu thang điểm' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/bắt đầu từ 0 điểm/i);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('saves valid updated thresholds and presets to workspace store', async () => {
    const user = userEvent.setup();
    const { onClose } = renderScaleModal();

    // Switch to A+ preset first
    await user.click(screen.getByRole('button', { name: /Thang có A\+/i }));
    expect(screen.getByText('9.0 – 10.0')).toBeInTheDocument();

    // Adjust top tier threshold from 9.0 to 9.2
    const topMinInput = screen.getByLabelText('Ngưỡng điểm hệ 10 mức 1');
    await user.clear(topMinInput);
    await user.type(topMinInput, '9.2');

    await user.click(screen.getByRole('button', { name: 'Lưu thang điểm' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('scale-probe').textContent).toContain('A+:9.2:4');
  });

  it('closes on Escape key', () => {
    const { onClose } = renderScaleModal();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
