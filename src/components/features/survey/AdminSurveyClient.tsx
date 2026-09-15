'use client';

import { useCallback, useEffect, useState } from 'react';
import { PageHeader, Tab, TabList, TabPanel, Tabs } from '@/components/ui';
import { AdminSurveyForm } from '@/components/features/survey/AdminSurveyForm';
import { AdminSurveyResultsPanel } from '@/components/features/survey/AdminSurveyResultsPanel';
import type { AdminSurveyResponseSummary, AdminSurveyResults } from '@/lib/admin-survey/types';
import { useNotifications } from '@/hooks/useNotifications';

export default function AdminSurveyClient() {
  const { showNotification } = useNotifications();
  const [tab, setTab] = useState('form');
  const [latest, setLatest] = useState<AdminSurveyResponseSummary | null>(null);
  const [results, setResults] = useState<AdminSurveyResults | null>(null);
  const [loadingForm, setLoadingForm] = useState(true);
  const [loadingResults, setLoadingResults] = useState(true);

  const loadForm = useCallback(async () => {
    setLoadingForm(true);
    try {
      const res = await fetch('/api/admin/survey', { credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showNotification(json.error || 'Failed to load survey', 'error');
        return;
      }
      setLatest(json.data?.latestResponse ?? null);
    } catch {
      showNotification('Failed to load survey', 'error');
    } finally {
      setLoadingForm(false);
    }
  }, [showNotification]);

  const loadResults = useCallback(async () => {
    setLoadingResults(true);
    try {
      const res = await fetch('/api/admin/survey/results', { credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showNotification(json.error || 'Failed to load results', 'error');
        return;
      }
      setResults(json.data);
    } catch {
      showNotification('Failed to load results', 'error');
    } finally {
      setLoadingResults(false);
    }
  }, [showNotification]);

  useEffect(() => {
    void loadForm();
    void loadResults();
  }, [loadForm, loadResults]);

  return (
    <div className="space-y-6 p-6">
      <PageHeader
        title="Product feedback"
        description="Rate how useful Parenta is, which modules slow you down, and which recent changes you would undo."
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabList>
          <Tab value="form">Give feedback</Tab>
          <Tab value="results">Results</Tab>
        </TabList>
        <TabPanel value="form">
          {loadingForm ? (
            <div className="h-64 animate-pulse rounded-lg bg-gray-100" />
          ) : (
            <AdminSurveyForm
              latestResponse={latest}
              onSubmitted={(response) => {
                setLatest(response);
                void loadResults();
                setTab('results');
              }}
            />
          )}
        </TabPanel>
        <TabPanel value="results">
          <AdminSurveyResultsPanel results={results} loading={loadingResults} />
        </TabPanel>
      </Tabs>
    </div>
  );
}
