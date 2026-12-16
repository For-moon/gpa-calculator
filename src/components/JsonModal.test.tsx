import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile, createSampleSemesters } from '../engine/presets';
import type { AppWorkspace } from '../engine/types';
import { exportProfileJson, exportWorkspaceJson } from '../engine/validation';
import type { StorageAdapter } from '../storage/adapter';
import { WorkspaceProvider, useWorkspaceStore } from '../state/useWorkspaceStore';
import { JsonModal } from './JsonModal';

afterEach(() => {
  cleanup();
});

function createMemoryAdapter(): StorageAdapter {
  return {
    loadWorkspace: async () => null,
    saveWorkspace: async () => ({ ok: true }),
  };
}

function WorkspaceProbe() {
  const { workspace, activeProfile } = useWorkspaceStore();
  return (
    <div data-testid="workspace-probe">
      {`${workspace.profiles.length}|${activeProfile.id}|${activeProfile.name}|${activeProfile.semesters.length}`}
    </div>
  );
}

function renderJsonModal(props?: {
  isOpen?: boolean;
  onClose?: () => void;
  initialWorkspace?: AppWorkspace;
}) {
  const starter = createDefaultProfile('Hồ sơ gốc');
  const initialWorkspace: AppWorkspace = props?.initialWorkspace ?? {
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
      <WorkspaceProbe />
      <JsonModal isOpen={props?.isOpen ?? true} onClose={onClose} />
    </WorkspaceProvider>,
  );

  return { ...utils, onClose, starter };
}

describe('JsonModal', () => {
  it('does not render dialog when closed', () => {
    renderJsonModal({ isOpen: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('rejects invalid pasted JSON text with clear Vietnamese error feedback', async () => {
    const user = userEvent.setup();
    const { onClose } = renderJsonModal();

    const textarea = screen.getByLabelText('Dán nội dung JSON');
    await user.click(textarea);
    fireEvent.change(textarea, { target: { value: '{ invalid json' } });

    await user.click(screen.getByRole('button', { name: 'Kiểm tra JSON' }));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Chuỗi JSON không hợp lệ/i);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('workspace-probe').textContent).toContain('1|');
  });

  it('rejects invalid uploaded JSON file with clear Vietnamese error feedback', async () => {
    const user = userEvent.setup();
    renderJsonModal();

    const badPayload = JSON.stringify({ schemaVersion: 99, foo: 'bar' });
    const badFile = new File([badPayload], 'bad.json', { type: 'application/json' });
    const fileInput = screen.getByLabelText('Chọn tệp JSON để nhập');

    await user.upload(fileInput, badFile);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/schemaVersion/i);
  });

  it('imports a valid single Profile file as a new profile into the workspace store', async () => {
    const user = userEvent.setup();
    const { onClose } = renderJsonModal();

    const importedProfile = createDefaultProfile('Hồ sơ Kinh tế');
    importedProfile.semesters = createSampleSemesters();
    const validProfileJson = exportProfileJson(importedProfile);

    const file = new File([validProfileJson], 'profile.json', {
      type: 'application/json',
    });
    const fileInput = screen.getByLabelText('Chọn tệp JSON để nhập');
    await user.upload(fileInput, file);

    expect(await screen.findByText('Hồ sơ hợp lệ sẵn sàng nhập')).toBeInTheDocument();
    expect(
      screen.getByText('Hồ sơ Kinh tế', { selector: 'strong' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/2 học kỳ/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Thêm thành hồ sơ mới' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    const probe = screen.getByTestId('workspace-probe').textContent ?? '';
    expect(probe).toMatch(/^2\|/);
    expect(probe).toContain('Hồ sơ Kinh tế|2');
  });

  it('overwrites matching profile when choosing "Ghi đè hồ sơ trùng"', async () => {
    const user = userEvent.setup();
    const { onClose, starter } = renderJsonModal();

    const updatedStarter = {
      ...starter,
      name: 'Hồ sơ đã cập nhật',
      semesters: createSampleSemesters(),
    };
    const textarea = screen.getByLabelText('Dán nội dung JSON');
    fireEvent.change(textarea, {
      target: { value: exportProfileJson(updatedStarter) },
    });
    await user.click(screen.getByRole('button', { name: 'Kiểm tra JSON' }));

    expect(
      await screen.findByText(/Tìm thấy hồ sơ trùng mã/i),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ghi đè hồ sơ trùng' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('workspace-probe').textContent).toBe(
      `1|${starter.id}|Hồ sơ đã cập nhật|2`,
    );
  });

  it('imports a valid AppWorkspace payload after confirmation', async () => {
    const user = userEvent.setup();
    const { onClose } = renderJsonModal();

    const p1 = createDefaultProfile('Hồ sơ A');
    const p2 = createDefaultProfile('Hồ sơ B');
    const nextWs: AppWorkspace = {
      schemaVersion: 1,
      activeProfileId: p2.id,
      profiles: [p1, p2],
    };

    const textarea = screen.getByLabelText('Dán nội dung JSON');
    fireEvent.change(textarea, { target: { value: exportWorkspaceJson(nextWs) } });
    await user.click(screen.getByRole('button', { name: 'Kiểm tra JSON' }));

    expect(await screen.findByText(/2 hồ sơ/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nhập toàn bộ dữ liệu' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('workspace-probe').textContent).toBe(
      `2|${p2.id}|Hồ sơ B|0`,
    );
  });

  it('closes on Escape key', () => {
    const { onClose } = renderJsonModal();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows "Ghi đè hồ sơ hiện tại" when imported profile id does not match any existing profile and resets file input after upload', async () => {
    const user = userEvent.setup();
    const { onClose, starter } = renderJsonModal();

    const unmatched = createDefaultProfile('Hồ sơ từ bạn bè');
    unmatched.semesters = createSampleSemesters();
    const file = new File([exportProfileJson(unmatched)], 'friend.json', {
      type: 'application/json',
    });

    const fileInput = screen.getByLabelText('Chọn tệp JSON để nhập') as HTMLInputElement;
    await user.upload(fileInput, file);

    expect(await screen.findByText('Hồ sơ hợp lệ sẵn sàng nhập')).toBeInTheDocument();
    expect(fileInput.value).toBe('');
    expect(
      screen.getByText(/Chọn "Ghi đè hồ sơ hiện tại"/i),
    ).toBeInTheDocument();

    const overwriteBtn = screen.getByRole('button', { name: 'Ghi đè hồ sơ hiện tại' });
    await user.click(overwriteBtn);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('workspace-probe').textContent).toBe(
      `1|${starter.id}|Hồ sơ từ bạn bè|2`,
    );
  });
});
