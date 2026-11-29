export type MarkdownSourceType = 'github' | 'gitlab' | 'url' | 'upload' | 'compose';

export interface AuthorProfile {
  id: string;
  name: string;
  headline: string;
  company: string;
  avatarUrl: string;
}

export interface PlannedSlide {
  slideNumber: number;
  kind: 'hook' | 'bullets' | 'code' | 'table' | 'cta';
  title: string;
  bullets: string[];
  codeOrTable?: string;
  speakerHook: string;
}

export interface PostVariant {
  style: 'Technical' | 'Storytelling' | 'Concise';
  hook: string;
  body: string;
  takeaways: string[];
  hashtags: string[];
  fullPost: string;
  unicodePost: string;
}

export interface DocReviewIssue {
  id: string;
  severity: 'warning' | 'suggestion';
  category: 'links' | 'title' | 'code_block' | 'opening';
  message: string;
  canAutoFix: boolean;
  fixLabel?: string;
  fixedTitle?: string;
  targetSnippet?: string;
  replacementSnippet?: string;
}

export interface DocReviewResult {
  status: 'ready' | 'needs_attention';
  summary: string;
  issues: DocReviewIssue[];
  modelUsed?: string;
}

export interface MarkdownDocPost {
  id: string;
  slug: string;
  author: AuthorProfile;
  postText: string;
  hashtags: string[];
  docTitle: string;
  docDescription: string;
  markdown: string;
  sourceType: MarkdownSourceType;
  sourceUrl?: string;
  sourceLabel: string;
  createdAt: string;
  ogKeywords?: string[];
  ogImageUrl?: string;
  plannedSlides?: PlannedSlide[];
  suggestedQuestions?: string[];
}

export interface FetchMarkdownResponse {
  markdown: string;
  title: string;
  description: string;
  sourceType: MarkdownSourceType;
  resolvedRawUrl: string;
  sourceLabel: string;
}
