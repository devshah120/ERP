"use client";

import { useParams } from "next/navigation";
import ReportBuilder from "@/components/hr/customReports/ReportBuilder";

/** A saved custom report: opens on its preview (?run=1 opens it generated). */
export default function CustomReportPage() {
  const { id } = useParams<{ id: string }>();
  return <ReportBuilder key={id} id={id} />;
}
