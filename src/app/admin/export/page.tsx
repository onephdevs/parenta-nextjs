import { Metadata } from 'next';
import AdvancedExportManager from '@/components/features/AdvancedExportManager';
import {
  Alert,
  PageHeader,
} from '@/components/ui';

export const metadata: Metadata = {
  title: 'Advanced Export | Property Management',
  description: 'Create custom reports and manage data exports',
};

export default async function AdvancedExportPage() {
  return (
    <div className="space-y-8">
      <PageHeader
        title="Advanced Export Manager"
        description="Create custom reports and manage data exports"
      />

      <AdvancedExportManager />

      <Alert variant="info" title="Export Features">
        <ul className="list-inside list-disc space-y-1">
          <li>Export data in multiple formats: CSV, Excel, PDF, and JSON</li>
          <li>Create custom reports with filters and field selection</li>
          <li>Schedule automated exports with email delivery</li>
          <li>Large exports are processed in the background</li>
          <li>Download links expire after 7 days for security</li>
          <li>All exports are logged for audit purposes</li>
        </ul>
      </Alert>
    </div>
  );
}
