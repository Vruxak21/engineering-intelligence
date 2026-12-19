import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RepositoryDetail } from "@/components/repositories/repository-detail";

export const metadata: Metadata = {
  title: "Repository",
  description: "Imported repository snapshot and files.",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function RepositoryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const repositoryId = id.toLowerCase();
  // A new id gets fresh component state (review N-4).
  return <RepositoryDetail key={repositoryId} repositoryId={repositoryId} />;
}
