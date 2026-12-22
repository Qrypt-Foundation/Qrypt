interface StoredBlob {
  body: string;
  previous?: string;
  etag: string;
  uploadedAt: Date;
}
export const stub: {
  blobs: Map<string, StoredBlob>;
  ops: { put: number; list: number; del: number; get: number };
  blocked: boolean;
  beforePut: (() => void | Promise<void>) | null;
};
