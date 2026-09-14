export interface FeedbackPublishOk {
  ok: true;
  url?: string;
}

export interface FeedbackPublishFail {
  ok: false;
}

export type FeedbackPublishResult = FeedbackPublishOk | FeedbackPublishFail;

export interface GithubIssueDraft {
  title: string;
  body: string;
}

export interface FrasmaTaskDraft {
  title: string;
  description: string;
}

export interface GithubIssueClient {
  createIssue(draft: GithubIssueDraft): Promise<FeedbackPublishResult>;
}

export interface FrasmaTaskClient {
  createTask(draft: FrasmaTaskDraft): Promise<FeedbackPublishResult>;
}
