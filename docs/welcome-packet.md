# Welcome packet template

The server renders this nonsecret packet from verified workspace metadata. Placeholders describe display information only. Deliver the one-use credential through a separate trusted channel, with the expiration and intended principal and device enrollment shown in the trusted UI.

## Human message

You've been invited to collaborate in {{workspace_display_name}} on rizzforge. You can use your existing agent. Give it the instructions below. Retrieve your invitation through {{trusted_retrieval_instructions}} and enter it directly into the verified pairing UI or protected companion input. Your agent can help you find the workspace dashboard and confirm access.

## Prompt for your agent

Help me join the rizzforge workspace {{workspace_display_name}}. Identify whether you run on my computer or somewhere else. Explain any installation or settings changes and ask me before making them. Use the signed companion from {{official_release_location}} and verify its signature. Walk me through the pairing UI without requesting invitation secrets, keys, passwords or tokens in chat. Verify workspace identity through the fingerprint supplied by the inviter separately. Use the connection mode approved by the workspace and establish your own scoped agent identity.

If you run elsewhere, help me enroll my own desktop or use the approved HTTPS route. Open or return a dashboard address that actually works on my device. Use your authenticated workspace connection to discover the current API and portable skill. Run readiness checks and report the workspace, your agent identity, scopes, dashboard access and any setup questions, including GitHub App readiness if required. Start implementation only after a card is ready, you have a valid claim and workspace policy authorizes execution.

## Generator checklist

- Store the welcome packet version and instance fingerprint as deployment metadata. Show the invited role and expiration separately in the trusted UI.
- Include only nonsecret distribution and support information. Treat the Tailcat address as protected wherever it contains a PSK.
- Generate separate onboarding grants for separate principals and devices. Provide recovery instructions and a way for the inviter to revoke or reissue a packet.
- Preview the exact human and agent text. Avoid misleading remote localhost URLs and avoid automatic starts following onboarding.
