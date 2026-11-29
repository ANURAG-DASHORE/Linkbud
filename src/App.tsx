import React, { useCallback, useEffect, useState } from 'react';
import type { MarkdownDocPost } from './types';
import { TopNav, type NavTab } from './components/TopNav';
import { StudioView } from './components/StudioView';
import { MyDocsView } from './components/MyDocsView';
import { StandaloneViewer } from './components/StandaloneViewer';
import { HowItWorksView } from './components/HowItWorksView';

function parseViewerSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/v\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('studio');
  const [viewerSlug, setViewerSlug] = useState<string | null>(() =>
    typeof window !== 'undefined' ? parseViewerSlugFromPath(window.location.pathname) : null
  );

  const [docs, setDocs] = useState<MarkdownDocPost[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [persistenceNote, setPersistenceNote] = useState<string | null>(null);

  const loadDocs = useCallback(async () => {
    setLoadingDocs(true);
    try {
      const res = await fetch('/api/posts');
      if (res.ok) {
        const data = await res.json();
        setDocs(data.posts || []);
        if (data.persistence && data.persistence.persistent === false && data.persistence.note) {
          setPersistenceNote(data.persistence.note);
        } else {
          setPersistenceNote(null);
        }
      }
    } finally {
      setLoadingDocs(false);
    }
  }, []);

  useEffect(() => {
    loadDocs();
  }, [loadDocs]);

  useEffect(() => {
    const onPopState = () => {
      setViewerSlug(parseViewerSlugFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const openStandalone = (slug: string) => {
    window.history.pushState({}, '', `/v/${slug}`);
    setViewerSlug(slug);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeStandalone = (targetTab: NavTab = 'studio') => {
    window.history.pushState({}, '', '/');
    setViewerSlug(null);
    setActiveTab(targetTab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectTab = (tab: NavTab) => {
    if (viewerSlug) {
      closeStandalone(tab);
      return;
    }
    setActiveTab(tab);
  };

  const handleDeleteDoc = async (id: string) => {
    const res = await fetch(`/api/posts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      setDocs((prev) => prev.filter((d) => d.id !== id));
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F2EE] text-slate-900">
      <TopNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onNewDoc={() => handleSelectTab('studio')}
      />

      {viewerSlug ? (
        <StandaloneViewer
          slug={viewerSlug}
          initialDoc={docs.find((d) => d.slug === viewerSlug)}
          onBackHome={() => closeStandalone('studio')}
        />
      ) : activeTab === 'docs' ? (
        <MyDocsView
          docs={docs}
          loading={loadingDocs}
          persistenceNote={persistenceNote}
          onOpenStandalone={openStandalone}
          onOpenStudio={() => setActiveTab('studio')}
          onDeleteDoc={handleDeleteDoc}
          onImportedDocs={(merged) => setDocs(merged)}
        />
      ) : activeTab === 'guide' ? (
        <HowItWorksView onOpenStudio={() => setActiveTab('studio')} />
      ) : (
        <StudioView
          persistenceNote={persistenceNote}
          onPublished={(newDoc) => {
            setDocs((prev) => [newDoc, ...prev]);
          }}
          onOpenStandalone={openStandalone}
        />
      )}
    </div>
  );
}
