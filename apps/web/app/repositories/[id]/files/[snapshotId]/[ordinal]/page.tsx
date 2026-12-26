import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FileView } from "@/components/repositories/file-view";
import { isOrdinal, isUuid } from "@/lib/identifiers";

export const metadata: Metadata = {
  title: "File",
  description: "A source file of one imported snapshot.",
};

export default async function FilePage({
  params,
}: {
  params: Promise<{ id: string; snapshotId: string; ordinal: string }>;
}) {
  const { id, snapshotId, ordinal } = await params;
  if (!isUuid(id) || !isUuid(snapshotId) || !isOrdinal(ordinal)) notFound();
  const target = {
    repositoryId: id.toLowerCase(),
    snapshotId: snapshotId.toLowerCase(),
    ordinal: Number(ordinal),
  };
  return <FileView key={Object.values(target).join("/")} {...target} />;
}
