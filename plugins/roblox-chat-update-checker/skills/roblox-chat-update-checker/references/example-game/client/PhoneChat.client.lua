-- Made-up example. A phone screen that draws its own messages.
local TextChatService = game:GetService("TextChatService")
local phone = script.Parent
local channel = TextChatService:WaitForChild("TextChannels"):WaitForChild("Phone")

channel.MessageReceived:Connect(function(message)
	local bubble = phone.Template:Clone()
	bubble.Text = message.Text
	bubble.Parent = phone.Messages
end)

phone.Send.Activated:Connect(function()
	channel:SendAsync(phone.Input.Text)
end)
