import type { Metadata } from "next";
import { RepositoriesView } from "@/components/repositories/repositories-view";

export const metadata: Metadata = {
  title: "Repositories",
  description: "Import public GitHub repositories into local projects.",
};

export default function RepositoriesPage() {
  return <RepositoriesView />;
}
