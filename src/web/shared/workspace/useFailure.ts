import { useCallback, useState } from "react";
import { failureSnapshot, type Feedback } from "../api/feedback";

export function useFailure() {
  const [state,setState] = useState<{error:string;feedback?:Feedback;reviewHint?:string}>({error:""});
  const setError = useCallback((error:unknown,reviewHint?:string) =>
    setState({...failureSnapshot(error),reviewHint}),[]);
  return [state.error,setError,state.feedback,state.reviewHint] as const;
}
