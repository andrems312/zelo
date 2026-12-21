import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/api';
import { IssueFormDialog } from './issue-form';
import { issuesQuery } from './queries';
import { IssueList } from './ui';

/** Solicitações do imóvel: as mesmas da área Solicitações, só deste imóvel. */
export function IssuesTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(issuesQuery(propertyId));
  const [creating, setCreating] = useState(false);

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando solicitações" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  return (
    <>
      <IssueList issues={list.data} showProperty={false} onNew={canEdit ? () => setCreating(true) : undefined} />
      <IssueFormDialog open={creating} onClose={() => setCreating(false)} propertyId={propertyId} />
    </>
  );
}
