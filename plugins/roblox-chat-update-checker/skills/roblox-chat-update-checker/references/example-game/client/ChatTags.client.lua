-- Made-up example. Adds a VIP tag in front of names.
local Players = game:GetService("Players")
local TextChatService = game:GetService("TextChatService")

TextChatService.OnIncomingMessage = function(message: TextChatMessage)
	local properties = Instance.new("TextChatMessageProperties")
	local player = message.TextSource and Players:GetPlayerByUserId(message.TextSource.UserId)
	if player and player:GetAttribute("VIP") then
		properties.PrefixText = "<font color='#F5CD30'>[VIP]</font> " .. message.PrefixText
	end
	return properties
end
