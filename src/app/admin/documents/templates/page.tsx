import { Metadata } from 'next';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { listLeaseTemplates } from '@/lib/api/lease-templates';
import { Button, ListStatusLine, PageHeader } from '@/components/ui';
import DocumentTemplatesList from '@/components/features/DocumentTemplatesList';

export const metadata: Metadata = {
  title: 'Lease Templates | Property Management',
  description: 'Lease templates managed in Lease Designer',
};

export default async function DocumentTemplatesPage() {
  let templates: Awaited<ReturnType<typeof listLeaseTemplates>> = [];
  try {
    templates = await listLeaseTemplates();
  } catch (err) {
    console.error('Failed to load lease templates:', err);
  }

  const published = templates.filter((t) => t.status === 'published').length;
  const drafts = templates.filter((t) => t.status === 'draft').length;

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        title="Lease templates"
        description="Templates are managed in Lease Designer — this list stays in sync with that editor."
        actions={
          <Link href="/admin/documents/lease-designer">
            <Button leftIcon={<Plus className="h-4 w-4" />}>Open Lease Designer</Button>
          </Link>
        }
      />

      <ListStatusLine
        items={[
          { key: 'total', label: `${templates.length} templates`, dot: 'bg-gray-400' },
          { key: 'published', label: `${published} published`, dot: 'bg-emerald-600' },
          {
            key: 'drafts',
            label: `${drafts} drafts`,
            dot: 'bg-amber-500',
            emphasis: drafts > 0,
          },
        ]}
      />

      <DocumentTemplatesList
        templates={templates.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          status: t.status,
          version: t.version,
          isSystem: t.isSystem,
          updatedAt: t.updatedAt,
        }))}
      />
    </div>
  );
}
