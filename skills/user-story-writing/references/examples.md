# User story writing: examples

Two epics in the structure `SKILL.md` sets out. Read them to see the shape; `SKILL.md` wins on any difference.

<examples>
<example_1>
<epic>
<title>Media Asset Filtering System</title>
<description>Implement a comprehensive filtering system for the ContentHub Media Assets tab that enables users to efficiently search and organize assets based on multiple criteria. This system will improve workflow efficiency by allowing users to quickly find relevant assets and maintain their preferred filter settings.</description>
<key_objectives>
- Streamline asset discovery process
- Enable precise asset targeting through multiple filter combinations
- Support collaborative workflows through shared filters
- Maintain consistent user preferences across sessions
</key_objectives>
<stories>
<story>
<title>Locale-based Asset Filtering</title>
<description>As a content manager, I want to filter assets based on locale settings so that I can focus on specific language versions of content.</description>
<acceptance_criteria>
- Filter dropdown for locales is available in the ContentHub Media Assets tab
- All available locales are listed in the dropdown
- Selected locale filter shows only matching assets
- Multiple locale selections are supported
- Filter state is maintained when navigating away and back
- Clear filter option is available
- If the locale list fails to load, the dropdown shows an error and a retry option
</acceptance_criteria>
</story>
<story>
<title>QA Status Filtering</title>
<description>As a quality assurance specialist, I want to filter assets based on QA status so that I can efficiently manage my review workflow.</description>
<acceptance_criteria>
- QA status filter includes options: Not Reviewed, QA Approved, QA Rejected
- Selected status filter shows only matching assets
- Multiple status selections are supported
- Assets with any matching status are displayed
- Filter state is maintained when navigating away and back
- A filter combination with no matching assets shows an empty-state message instead of a blank grid
</acceptance_criteria>
</story>
<story>
<title>Shared Saved Filters</title>
<description>As a content manager, I want to save a filter combination and share it with my team so that everyone reviews the same set of assets.</description>
<acceptance_criteria>
- The current filter combination can be saved under a name
- Saved filters appear in a list for the user and the team members it was shared with
- Applying a saved filter sets every filter it contains
- The owner can rename or delete a saved filter
- Saving a filter under a name that already exists asks the user to rename it or overwrite the old one
- A shared filter that refers to a locale that no longer exists applies the remaining filters and says which one was skipped
</acceptance_criteria>
</story>
</stories>
</epic>
</example_1>
<example_2>
<epic>
<title>Media Asset Review Workflow</title>
<description>Create a comprehensive review system that enables efficient QA processes for single or multiple media assets in ContentHub. This workflow will provide a streamlined interface for reviewing assets, managing QA status, and maintaining notes.</description>
<key_objectives>
- Streamline the QA review process
- Ensure consistent status management
- Support detailed feedback capture
- Let reviewers work through a queue of assets in one session
</key_objectives>
<stories>
<story>
<title>Asset Slideshow Review Interface</title>
<description>As a content reviewer, I want a slideshow-style interface to review multiple assets in sequence so that I can complete reviews more efficiently.</description>
<acceptance_criteria>
- Modal displays one asset at a time
- Asset is centered and properly scaled
- Asset metadata is displayed
- Current position in queue is indicated (e.g., "3 of 10")
- Navigation controls allow moving forward/backward in the queue
- An asset that fails to load shows an error in its place, and the reviewer can skip to the next one
</acceptance_criteria>
</story>
<story>
<title>QA Status Management</title>
<description>As a quality analyst, I want to set and update QA status for assets during review so that I can track progress and communicate approval decisions.</description>
<acceptance_criteria>
- Status options (Not Reviewed, QA Approved, QA Rejected) are available
- Current status is clearly indicated
- Status changes are saved immediately
- Status updates are reflected in the main asset list
- Confirmation for status changes is provided
- If a status change fails to save, the previous status is restored and an error message says the change was not saved
</acceptance_criteria>
</story>
<story>
<title>Review Notes Capture</title>
<description>As a quality analyst, I want to add notes to an asset during review so that the content team knows why it was rejected.</description>
<acceptance_criteria>
- A notes field is available in the review modal for the current asset
- Saved notes appear in the asset details with the author and a timestamp
- Rejecting an asset requires a note
- A note over 2,000 characters is blocked with a message that states the limit
- Leaving an asset with an unsaved note asks for confirmation first
</acceptance_criteria>
</story>
</stories>
</epic>
</example_2>
</examples>
