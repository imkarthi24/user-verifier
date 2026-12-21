import { ulid } from 'ulid';

export interface IdGenerator {
  /** 26-char, time-sortable id. Used as verification_requests.public_id. */
  ulid(): string;
}

export const ulidGenerator: IdGenerator = { ulid: () => ulid() };
