-- Made-up example. Players can write on their shop sign. There is no time limit.
local TextService = game:GetService("TextService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

ReplicatedStorage.SetSign.OnServerEvent:Connect(function(player, text)
	local ok, result = pcall(function()
		return TextService:FilterStringAsync(text, player.UserId):GetNonChatStringForBroadcastAsync()
	end)
	if ok then
		workspace.Signs[player.Name].Board.Label.Text = result
	end
end)
