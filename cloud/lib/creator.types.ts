export interface PublicVideo {
  id: string;
  url: string;
  kind: 'video';
  caption: string;
  views: number | null;
  pinned: null;
  createdAt: null;
  thumbnail: string;
  preview: string;
  coverStatus: string;
}

export interface PublicEvidence {
  status: 'ok';
  handle: string;
  url: string;
  collectedAt: string;
  followers: number | null;
  bio: string;
  emails: string[];
  contacts: { type: string; value: string }[];
  posts: PublicVideo[];
  sample: {
    selected: PublicVideo[];
    available: number;
    count: number;
    mean: number | null;
    complete: false;
  };
  images: { label: string; dataUrl: string }[];
  method: string;
  limitations: string[];
}
