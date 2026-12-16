import { useMemo, useState } from 'react';
import { CourseList } from './components/CourseList';
import { JsonModal } from './components/JsonModal';
import { R2Modal } from './components/R2Modal';
import { ScaleModal } from './components/ScaleModal';
import { SemesterTabs } from './components/SemesterTabs';
import { SummarySidebar } from './components/SummarySidebar';
import { TopBar } from './components/TopBar';
import type { AppWorkspace } from './engine/types';
import { isR2Configured, R2_CONFIG, type R2Config } from './r2.config';
import { WorkspaceProvider } from './state/useWorkspaceStore';
import type { StorageAdapter } from './storage/adapter';
import { createR2Client, type R2Client } from './storage/r2Client';

export type AppProps = {
  adapter?: StorageAdapter;
  initialWorkspace?: AppWorkspace;
  r2Config?: R2Config;
  r2Client?: R2Client;
};

/**
 * Root GPA calculator & simulator application integrating multi-profile top bar,
 * semester/course workspace, sticky summary/target sidebar, and configuration modals.
 */
export default function App({
  adapter,
  initialWorkspace,
  r2Config,
  r2Client,
}: AppProps) {
  const [scaleModalOpen, setScaleModalOpen] = useState(false);
  const [jsonModalOpen, setJsonModalOpen] = useState(false);
  const [r2ModalOpen, setR2ModalOpen] = useState(false);

  const { workerUrl, syncToken } = r2Config ?? R2_CONFIG;
  const resolvedR2Client = useMemo(
    () =>
      r2Client ??
      (isR2Configured({ workerUrl, syncToken })
        ? createR2Client({ workerUrl, syncToken })
        : null),
    [r2Client, workerUrl, syncToken],
  );

  return (
    <WorkspaceProvider
      adapter={adapter}
      initialWorkspace={initialWorkspace}
      r2Client={resolvedR2Client}
    >
      <div className="app-shell">
        <TopBar
          onOpenScaleModal={() => setScaleModalOpen(true)}
          onOpenJsonModal={() => setJsonModalOpen(true)}
          onOpenR2Modal={() => setR2ModalOpen(true)}
          r2Configured={Boolean(resolvedR2Client)}
        />

        <main className="dashboard-grid">
          <div className="dashboard-main">
            <SemesterTabs />
            <CourseList />
          </div>

          <SummarySidebar />
        </main>

        <ScaleModal
          isOpen={scaleModalOpen}
          onClose={() => setScaleModalOpen(false)}
        />
        <JsonModal
          isOpen={jsonModalOpen}
          onClose={() => setJsonModalOpen(false)}
        />
        <R2Modal
          isOpen={r2ModalOpen}
          onClose={() => setR2ModalOpen(false)}
          config={r2Config}
          client={resolvedR2Client ?? undefined}
        />
      </div>
    </WorkspaceProvider>
  );
}
