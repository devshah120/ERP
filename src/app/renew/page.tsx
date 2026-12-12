import AuthLayout from "@/components/auth/AuthLayout";
import RenewForm from "./RenewForm";

/**
 * Public: where a signed-out user lands when their company's licence has run out.
 * Nothing is deleted; entering a renewal key opens the workspace again.
 */
export default function RenewPage() {
  return (
    <AuthLayout>
      <RenewForm />
    </AuthLayout>
  );
}
