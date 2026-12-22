import { PublicHeader } from "@/components/branding";
import { SignIn } from "@/components/sign-in";

export const metadata={title:"Staff sign in",robots:{index:false,follow:false}};
export const dynamic = "force-dynamic";

export default async function SignInPage({searchParams}:{searchParams:Promise<{expired?:string}>}) {
  return <><PublicHeader/><SignIn google={process.env.GOOGLE_SIGN_IN_ENABLED === "true"} expired={(await searchParams).expired === "1"}/></>;
}
