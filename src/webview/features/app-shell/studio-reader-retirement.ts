import { sameStudioReaderAddress, type StudioReaderAddress, type StudioReaderRetired } from '@shared/contracts/studio-reader';

export function retiresStudioReader(
  retired: StudioReaderRetired,
  attached: StudioReaderAddress | undefined,
  revision: number,
): boolean {
  // A retirement can arrive after the earlier supersession or attachment delivery failed.
  return retired.navigationRevision > revision || (attached !== undefined && sameStudioReaderAddress(attached, retired));
}
