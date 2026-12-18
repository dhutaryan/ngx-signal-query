// Every run needs retry and retryDelay (see DefaultedMutationOptions):
// injectMutation gets them from QueryClient.defaultMutationOptions. A spec that
// builds a run without injectMutation passes these instead, and the run doesn't
// retry, which is the built-in default.
export const noRetry = { retry: 0, retryDelay: 0 }
