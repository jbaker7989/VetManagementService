# VetScribe development constitution

## I. Spec-driven development with GitHub Spec Kit

Use the [GitHub Spec Kit workflow](https://github.github.com/spec-kit/quickstart.html). Start from the story and its testable acceptance criteria, then carry the requirements through the feature's `spec.md`, `plan.md`, and `tasks.md`. Keep those artifacts aligned with the associated GitHub issue. Use Spec Kit's clarify, checklist, and analyze steps for production work. Implement from the task list and run converge to verify the result against the specification and plan.

## II. Test-driven development

Write a test for the required behavior before changing the implementation. Run it and confirm it fails for the expected reason. Implement the behavior, verify the tests pass, then refactor as needed with the tests still passing. For bug stories, the first failing test should reproduce the reported defect.

## III. Three automated test levels per story

Every development story must add at least three distinct automated tests:

- **Unit:** Verify the changed logic in isolation.
- **Integration:** Verify the changed behavior across a real project boundary, such as an API and its datastore.
- **End-to-end:** Verify the story through its normal user or system entry point and assert the resulting outcome.

List these tests in the story's Spec Kit tasks and map each one to an acceptance criterion. Existing regression coverage supplements the three new tests. A story is complete when all three levels pass and the test results are recorded in the story or pull request.
