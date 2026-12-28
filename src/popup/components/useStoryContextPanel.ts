import { useCallback, useEffect, useState } from 'react';
import {
  sendStoryContextPanelMessage,
} from './storyContextPanelHelpers';
import type {
  CreateProjectFromChapterResponse,
  PopupState,
  StoryContextProjectsResponse,
  StoryContextResponse,
} from '../../shared/types';

/**
 * Owns the popup story-context panel's loading, saving, linking, and promotion state.
 *
 * @param state - Saved popup state (languages drive refetching).
 * @param activeTabId - Active tab id.
 * @param activeTabTitle - Active tab title used for promotion.
 * @returns Panel state and action callbacks.
 */
export function useStoryContextPanel(
  state: PopupState,
  activeTabId: number | undefined,
  activeTabTitle: string | undefined,
) {
  const [response, setResponse] = useState<StoryContextResponse | null>(null);
  const [projects, setProjects] = useState<StoryContextProjectsResponse['projects']>([]);
  const [draft, setDraft] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [isLinking, setIsLinking] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadProjects = useCallback(async () => {
    const projectsResponse = await sendStoryContextPanelMessage<StoryContextProjectsResponse>({
      type: 'GET_STORY_CONTEXT_PROJECTS',
      target: 'background',
      source: 'popup',
      request: true,
    });
    if (projectsResponse?.status === 'success') setProjects(projectsResponse.projects ?? []);
  }, []);

  const loadContext = useCallback(async () => {
    const contextResponse = await sendStoryContextPanelMessage<StoryContextResponse>({
      type: 'GET_STORY_CONTEXT',
      target: 'background',
      source: 'popup',
      request: true,
      payload: { tabId: activeTabId },
    });
    if (contextResponse?.status === 'success') {
      setResponse(contextResponse);
      setDraft(contextResponse.note ?? '');
    }
  }, [activeTabId]);

  useEffect(() => {
    void loadContext();
    void loadProjects();
  }, [loadContext, loadProjects, state.sourceLang, state.targetLang]);

  const applyResponse = (next: StoryContextResponse | null, message?: string) => {
    if (!next || next.status !== 'success') {
      setError(next?.error || 'Story context request failed.');
      return;
    }
    setResponse(next);
    setDraft(next.note ?? '');
    setError(null);
    if (message) setStatus(message);
  };

  const handleSave = async () => {
    if (isSaving) return;
    setIsSaving(true);
    setStatus(null);
    setError(null);
    try {
      const next = await sendStoryContextPanelMessage<StoryContextResponse>({
        type: 'SET_STORY_CONTEXT',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { note: draft, tabId: activeTabId },
      });
      applyResponse(next, 'Saved');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClear = async () => {
    if (isClearing) return;
    setIsClearing(true);
    setStatus(null);
    setError(null);
    try {
      const next = await sendStoryContextPanelMessage<StoryContextResponse>({
        type: 'CLEAR_STORY_CONTEXT_SESSION',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { tabId: activeTabId },
      });
      applyResponse(next, 'Cleared');
    } finally {
      setIsClearing(false);
    }
  };

  const handleLinkProject = async (projectId: number | null) => {
    if (isLinking) return;
    setIsLinking(true);
    setStatus(null);
    setError(null);
    try {
      const next = await sendStoryContextPanelMessage<StoryContextResponse>({
        type: 'SET_CHAPTER_PROJECT',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { projectId, tabId: activeTabId },
      });
      applyResponse(next, projectId === null ? 'Unlinked' : 'Linked');
    } finally {
      setIsLinking(false);
    }
  };

  const handleCreateProject = async () => {
    if (isCreating) return;
    setIsCreating(true);
    setStatus(null);
    setError(null);
    try {
      const created = await sendStoryContextPanelMessage<CreateProjectFromChapterResponse>({
        type: 'CREATE_PROJECT_FROM_CHAPTER',
        target: 'background',
        source: 'popup',
        request: true,
        payload: { title: activeTabTitle, tabId: activeTabId },
      });
      if (!created || created.status !== 'success') {
        setError(created?.error || 'Failed to create Studio project.');
        return;
      }
      setStatus(
        created.alreadyLinked
          ? `Already linked to "${created.title}"`
          : `Created "${created.title}" (${created.adoptedJobCount ?? 0} pages adopted)`,
      );
      await loadContext();
      await loadProjects();
    } finally {
      setIsCreating(false);
    }
  };

  return {
    response,
    projects,
    draft,
    setDraft,
    isSaving,
    isClearing,
    isLinking,
    isCreating,
    status,
    error,
    setStatus,
    setError,
    handleSave,
    handleClear,
    handleLinkProject,
    handleCreateProject,
  };
}
