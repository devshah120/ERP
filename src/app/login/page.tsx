import { Suspense } from "react";
import { connection } from "next/server";
import { indiaToday, seasonFor } from "@/lib/seasons";
import LoginForm from "./LoginForm";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <Login />
    </Suspense>
  );
}

/** Rendered per request, so the season follows today's date (not the build's). */
async function Login() {
  await connection();
  return <LoginForm seasonId={seasonFor(indiaToday()).id} />;
}
