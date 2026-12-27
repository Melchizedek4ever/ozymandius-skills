-- Made-up example. A wheel of ready-made phrases.
local TextChatService = game:GetService("TextChatService")
local general = TextChatService:WaitForChild("TextChannels"):WaitForChild("RBXGeneral")

for _, button in script.Parent.Wheel:GetChildren() do
	if button:IsA("TextButton") then
		button.Activated:Connect(function()
			general:SendAsync(button.Text)
		end)
	end
end
